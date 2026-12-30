import { spawn } from 'node:child_process';

export const LAUNCHER_RELEASE = 'happier:launcher-release';

const launcherLifeline = new URL('./launcher_lifeline.mjs', import.meta.url).href;

// A detached Node child is outside the launcher's process group, so it cannot
// see the launcher being SIGKILLed. Give it an IPC lifeline that closes with the
// launcher; launcher_lifeline.mjs turns that close into the child's hangup.
function withLauncherLifeline(command, args, options = {}) {
  if (command !== process.execPath) return { args, options };
  const stdio = options.stdio ?? 'pipe';
  return {
    args: [`--import=${launcherLifeline}`, ...args],
    options: { ...options, stdio: [...(Array.isArray(stdio) ? stdio : [stdio, stdio, stdio]), 'ipc'] },
  };
}

export function spawnChildWithLauncherLifeline(command, args, options, spawnProcess = spawn) {
  const launched = withLauncherLifeline(command, args, options);
  return spawnProcess(command, launched.args, launched.options);
}

export function releaseChildFromLauncher(child) {
  if (!child.connected) return;
  child.send(LAUNCHER_RELEASE, error => {
    if (error && child.connected) console.error('[stack] background runner handoff failed:', error.message);
  });
  child.channel?.unref();
}

export function defaultForegroundChildBoundary() {
  return {
    spawn: spawnChildWithLauncherLifeline,
    interruptDetachedGroup(child) {
      if (child.pid !== undefined) process.kill(-child.pid, 'SIGINT');
    },
    sharesTerminal: () => process.platform !== 'win32' && process.stdin.isTTY === true,
    onSignal(handler) {
      const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'];
      for (const signal of signals) process.on(signal, handler);
      return () => {
        for (const signal of signals) process.off(signal, handler);
      };
    },
  };
}

export async function runForegroundChild({
  command, args, options, forwardTerminalInterruptToDetachedGroup = false, boundary = defaultForegroundChildBoundary(),
}) {
  const child = boundary.spawn(command, args, options);
  let interruptionSignal = null;
  const removeSignalHandlers = boundary.onSignal((signal) => {
    interruptionSignal ??= signal;
    // Ctrl+C in a terminal already reached a child in the same process group; a second one would cut its cleanup short.
    if (signal === 'SIGINT' && !options?.detached && boundary.sharesTerminal?.()) return;
    try {
      if (signal === 'SIGINT' && options?.detached && forwardTerminalInterruptToDetachedGroup && boundary.sharesTerminal?.()) {
        boundary.interruptDetachedGroup(child);
      } else {
        child.kill(signal);
      }
    } catch {
      // The child may already have reached its terminal state.
    }
  });
  try {
    return await new Promise((resolvePromise, rejectPromise) => {
      child.once('error', rejectPromise);
      child.once('close', (exitCode, signal) => resolvePromise(
        interruptionSignal ? { exitCode: null, signal: interruptionSignal } : { exitCode, signal },
      ));
    });
  } finally {
    removeSignalHandlers();
  }
}
