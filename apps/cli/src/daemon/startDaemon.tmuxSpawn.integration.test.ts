import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Exercise direct launch on a host outside the finite jobs slice.
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    readFile: (...args: Parameters<typeof actual.readFile>) =>
      args[0] === '/proc/self/cgroup' ? Promise.resolve('0::/user.slice/session.scope\n') : actual.readFile(...args),
  };
});

vi.mock('@/utils/spawnHappyCLI', () => {
  return {
    buildHappyCliSubprocessLaunchSpec: vi.fn((args: string[], options?: {
      runtimeDecision?: { runtime: 'node'; argvPrefix: string[]; env?: Record<string, string> };
    }) => {
      if (options?.runtimeDecision) {
        return {
          runtime: options.runtimeDecision.runtime,
          filePath: 'node',
          args: [...options.runtimeDecision.argvPrefix, ...args],
          env: options.runtimeDecision.env,
        };
      }
      const runtime = process.env.HAPPIER_CLI_SUBPROCESS_RUNTIME === 'bun' ? 'bun' : 'node';
      if (runtime === 'bun') {
        return {
          runtime,
          filePath: 'bun',
          args: ['/virtual/dist/index.mjs', ...args],
        };
      }
      return {
        runtime,
        filePath: 'node',
        args: ['--no-warnings', '--no-deprecation', '/virtual/dist/index.mjs', ...args],
      };
    }),
    pruneHappyCliRunnerSnapshots: vi.fn(),
  };
});

import { buildTmuxSpawnConfig } from './platform/tmux/spawnConfig';

describe('daemon tmux spawn config', () => {
  const originalRuntimeOverride = process.env.HAPPIER_CLI_SUBPROCESS_RUNTIME;
  const originalPath = process.env.PATH;

  beforeEach(() => {
    vi.stubEnv('DBUS_SESSION_BUS_ADDRESS', undefined);
    vi.stubEnv('XDG_RUNTIME_DIR', '/dev/null');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    if (originalRuntimeOverride === undefined) {
      delete process.env.HAPPIER_CLI_SUBPROCESS_RUNTIME;
    } else {
      process.env.HAPPIER_CLI_SUBPROCESS_RUNTIME = originalRuntimeOverride;
    }
    if (originalPath === undefined) {
      delete process.env.PATH;
    } else {
      process.env.PATH = originalPath;
    }
    vi.clearAllMocks();
  });

  it('uses merged env and bun runtime when configured', async () => {
    process.env.HAPPIER_CLI_SUBPROCESS_RUNTIME = 'bun';
    process.env.PATH = '/bin';

    const cfg = await buildTmuxSpawnConfig({
      agent: 'claude',
      directory: '/tmp',
      extraEnv: {
        FOO: 'bar',
      },
      tmuxCommandEnv: {
        TMUX_TMPDIR: '/custom/tmux',
      },
      extraArgs: ['--happy-terminal-mode', 'tmux'],
    });

    expect(cfg.commandTokens).toContain('bun');
    expect(cfg.tmuxEnv.PATH).toBe('/bin');
    expect(cfg.tmuxEnv.FOO).toBe('bar');
    expect(cfg.tmuxCommandEnv.TMUX_TMPDIR).toBe('/custom/tmux');
    expect(cfg.commandTokens).toEqual(expect.arrayContaining(['--happy-terminal-mode', 'tmux']));
  });

  it('uses the admitted immutable runner decision for the tmux child command', async () => {
    const immutableEntrypoint = '/runtime/.runner-snapshots/0123456789abcdef/index.mjs';
    const cfg = await buildTmuxSpawnConfig({
      agent: 'claude',
      directory: '/tmp',
      extraEnv: {},
      extraArgs: ['--happy-terminal-mode', 'tmux'],
      launchOptions: {
        runtimeDecision: {
          runtime: 'node',
          argvPrefix: ['--no-warnings', '--no-deprecation', immutableEntrypoint],
          env: { HAPPIER_TEST_ADMITTED_CLOSURE: '0123456789abcdef' },
        },
      },
    });

    expect(cfg.commandTokens).toEqual(expect.arrayContaining([
      immutableEntrypoint,
      'claude',
      '--happy-terminal-mode',
      'tmux',
    ]));
    expect(cfg.tmuxEnv.HAPPIER_TEST_ADMITTED_CLOSURE).toBe('0123456789abcdef');
  });

  it('applies the same final child hygiene as regular and Windows spawn modes', async () => {
    const originalValues = new Map<string, string | undefined>();
    const changedKeys = [
      'HAPPIER_DAEMON_STARTUP_SOURCE',
      'HAPPIER_STACK_ENV_FILE',
      'CLAUDECODE',
      'CLAUDE_CODE_ENTRYPOINT',
      'HAPPIER_SESSION_AUTOSTART_DAEMON',
      'HAPPIER_DAEMON_RUNTIME_ID',
      'HAPPIER_DAEMON_TAKEOVER',
    ] as const;
    for (const key of changedKeys) originalValues.set(key, process.env[key]);

    try {
      process.env.HAPPIER_DAEMON_STARTUP_SOURCE = 'background-service';
      process.env.HAPPIER_STACK_ENV_FILE = '/tmp/repo-dev/env';

      const cfg = await buildTmuxSpawnConfig({
        agent: 'claude',
        directory: '/tmp',
        // Exercise legacy child hygiene regardless of the host's systemd setup.
        unsetEnvKeys: ['DBUS_SESSION_BUS_ADDRESS'],
        extraEnv: {
          CLAUDECODE: '1',
          CLAUDE_CODE_ENTRYPOINT: 'parent',
          HAPPIER_SESSION_AUTOSTART_DAEMON: '1',
          HAPPIER_DAEMON_RUNTIME_ID: 'runtime-parent',
          HAPPIER_DAEMON_STARTUP_SOURCE: 'spoofed-child-value',
          HAPPIER_DAEMON_TAKEOVER: '1',
          HAPPIER_STACK_PROCESS_KIND: 'infra',
        },
      });

      expect(cfg.tmuxEnv.CLAUDECODE).toBeUndefined();
      expect(cfg.tmuxEnv.CLAUDE_CODE_ENTRYPOINT).toBeUndefined();
      expect(cfg.tmuxEnv.HAPPIER_SESSION_AUTOSTART_DAEMON).toBeUndefined();
      expect(cfg.tmuxEnv.HAPPIER_DAEMON_RUNTIME_ID).toBeUndefined();
      expect(cfg.tmuxEnv.HAPPIER_DAEMON_STARTUP_SOURCE).toBeUndefined();
      expect(cfg.tmuxEnv.HAPPIER_DAEMON_TAKEOVER).toBeUndefined();
      expect(cfg.tmuxEnv.HAPPIER_DAEMON_SPAWN_SELF_MIGRATE_CGROUP).toBeUndefined();
      expect(cfg.unsetEnvKeys).toContain('HAPPIER_DAEMON_SPAWN_SELF_MIGRATE_CGROUP');
      expect(cfg.tmuxEnv.HAPPIER_STACK_PROCESS_KIND).toBe('session');
    } finally {
      for (const [key, value] of originalValues) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });
});
