import type { SpawnSyncReturns } from 'node:child_process';

import { spawnBackgroundSync } from '../process/index.js';
import {
  buildReadWindowsScheduledTaskStatusPowerShellCommand,
  parseWindowsScheduledTaskStatusesPowerShellJson,
  splitQualifiedWindowsScheduledTaskName,
  type WindowsScheduledTaskStatusResult,
} from './windows.js';

/** Queries honor explicit operator limits and the containing operation's deadline. */
export function runWindowsScheduledTaskQuery(
  command: 'powershell.exe' | 'schtasks',
  args: readonly string[],
  deadlineMs?: number,
): SpawnSyncReturns<string> {
  const configuredTimeout = Number(String(process.env.HAPPIER_WINDOWS_SCHTASKS_TIMEOUT_MS ?? '').trim());
  const queryTimeout = Number.isFinite(configuredTimeout) && Number.isInteger(configuredTimeout) && configuredTimeout > 0
    ? configuredTimeout
    : undefined;
  const remainingMs = deadlineMs === undefined ? undefined : deadlineMs - Date.now();
  const timeout = remainingMs === undefined ? queryTimeout
    : queryTimeout === undefined ? remainingMs : Math.min(queryTimeout, remainingMs);
  if (timeout !== undefined && timeout <= 0) {
    return { pid: 0, status: null, signal: null, output: [null, '', ''], stdout: '', stderr: '',
      error: Object.assign(new Error('Scheduled Task query deadline elapsed'), { code: 'ETIMEDOUT' }) };
  }
  return spawnBackgroundSync(command, args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout,
  });
}

function runStatusCommand(args: readonly string[], deadlineMs?: number): string | null {
  const result = runWindowsScheduledTaskQuery('powershell.exe', args, deadlineMs);
  return result.status === 0 && !result.error ? result.stdout : null;
}

export function readWindowsScheduledTaskStatuses(
  qualifiedTaskNames: readonly string[],
  options: Readonly<{
    deadlineMs?: number;
    run?: (args: readonly string[]) => string | null;
  }> = {},
): ReadonlyMap<string, WindowsScheduledTaskStatusResult> {
  const folders = new Map<string, Map<string, string>>();
  for (const qualifiedName of qualifiedTaskNames) {
    const { taskPath, taskName } = splitQualifiedWindowsScheduledTaskName(qualifiedName);
    const names = folders.get(taskPath) ?? new Map<string, string>();
    names.set(qualifiedName, taskName);
    folders.set(taskPath, names);
  }

  const results = new Map<string, WindowsScheduledTaskStatusResult>();
  const run = options.run ?? ((args) => runStatusCommand(args, options.deadlineMs));
  for (const [taskPath, names] of folders) {
    try {
      const output = run([
        '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command',
        buildReadWindowsScheduledTaskStatusPowerShellCommand({ taskPath, taskNames: [...new Set(names.values())] }),
      ]);
      if (output === null) continue;
      const batch = parseWindowsScheduledTaskStatusesPowerShellJson(output);
      for (const [qualifiedName, taskName] of names) {
        const result = batch.get(taskName);
        if (result) results.set(qualifiedName, result);
      }
    } catch {
      // A scheduler process failure leaves this folder unobserved, never confirmed absent.
    }
  }
  return results;
}
