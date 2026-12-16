import { describe, expect, it } from 'vitest';

import { applyDaemonAutostartEnvForSession, shouldAutoStartDaemonAfterAuth } from './ensureDaemon';

describe('shouldAutoStartDaemonAfterAuth', () => {
  it('starts only when flagged and not in daemon process', () => {
    expect(
      shouldAutoStartDaemonAfterAuth({
        env: { HAPPIER_SESSION_AUTOSTART_DAEMON: '1' },
        isDaemonProcess: false,
        startedBy: 'terminal',
      }),
    ).toBe(true);
    expect(
      shouldAutoStartDaemonAfterAuth({
        env: { HAPPIER_SESSION_AUTOSTART_DAEMON: '0' },
        isDaemonProcess: false,
        startedBy: 'terminal',
      }),
    ).toBe(false);
    expect(
      shouldAutoStartDaemonAfterAuth({
        env: { HAPPIER_SESSION_AUTOSTART_DAEMON: '1' },
        isDaemonProcess: true,
        startedBy: 'terminal',
      }),
    ).toBe(false);
  });

  it('does not auto-start for daemon-started child sessions', () => {
    expect(
      shouldAutoStartDaemonAfterAuth({
        env: { HAPPIER_SESSION_AUTOSTART_DAEMON: '1' },
        isDaemonProcess: false,
        startedBy: 'daemon',
      }),
    ).toBe(false);
  });

  it('does not auto-start when guided setup owns the post-auth service reconciliation', () => {
    expect(
      shouldAutoStartDaemonAfterAuth({
        env: { HAPPIER_SESSION_AUTOSTART_DAEMON: '1' },
        isDaemonProcess: false,
        startedBy: 'terminal',
        callerIntent: 'setup-managed',
      }),
    ).toBe(false);
  });
});

describe('applyDaemonAutostartEnvForSession', () => {
  const defaultOrigin = { present: false, value: null };
  const daemonOrigin = { present: true, value: 'daemon' } as const;

  it('applies the selected backend terminal policy before generic defaults', () => {
    const stdinTty = process.stdin.isTTY;
    const stdoutTty = process.stdout.isTTY;
    Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });
    Object.defineProperty(process.stdout, 'isTTY', { value: true, configurable: true });
    try {
      const env: NodeJS.ProcessEnv = {};
      applyDaemonAutostartEnvForSession({ startedBy: defaultOrigin, env, autostartInInteractiveTerminal: false });
      expect(env.HAPPIER_SESSION_AUTOSTART_DAEMON).toBe('0');
      const explicit: NodeJS.ProcessEnv = { HAPPIER_SESSION_AUTOSTART_DAEMON: '1' };
      applyDaemonAutostartEnvForSession({ startedBy: defaultOrigin, env: explicit, autostartInInteractiveTerminal: false });
      expect(explicit.HAPPIER_SESSION_AUTOSTART_DAEMON).toBe('1');
      const daemon: NodeJS.ProcessEnv = {};
      applyDaemonAutostartEnvForSession({ startedBy: daemonOrigin, env: daemon, autostartInInteractiveTerminal: false });
      expect(daemon.HAPPIER_SESSION_AUTOSTART_DAEMON).toBeUndefined();
    } finally {
      Object.defineProperty(process.stdin, 'isTTY', { value: stdinTty, configurable: true });
      Object.defineProperty(process.stdout, 'isTTY', { value: stdoutTty, configurable: true });
    }
  });
  it('sets HAPPIER_SESSION_AUTOSTART_DAEMON=1 for session commands when unset', () => {
    const env: NodeJS.ProcessEnv = {};
    applyDaemonAutostartEnvForSession({ startedBy: defaultOrigin, env });
    expect(env.HAPPIER_SESSION_AUTOSTART_DAEMON).toBe('1');
  });

  it('does not set HAPPIER_SESSION_AUTOSTART_DAEMON for daemon-started session commands', () => {
    const env: NodeJS.ProcessEnv = {};
    applyDaemonAutostartEnvForSession({ startedBy: daemonOrigin, env });
    expect(env.HAPPIER_SESSION_AUTOSTART_DAEMON).toBeUndefined();
  });

  it('does not override an explicit HAPPIER_SESSION_AUTOSTART_DAEMON=0', () => {
    const env: NodeJS.ProcessEnv = { HAPPIER_SESSION_AUTOSTART_DAEMON: '0' };
    applyDaemonAutostartEnvForSession({ startedBy: defaultOrigin, env });
    expect(env.HAPPIER_SESSION_AUTOSTART_DAEMON).toBe('0');
  });
});
