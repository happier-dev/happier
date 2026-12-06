import type { SpawnSyncReturns } from 'node:child_process';

import { spawnBackgroundSync } from '../process/index.js';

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
