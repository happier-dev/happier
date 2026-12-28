import { spawnBackgroundSync } from '@happier-dev/cli-common/process';
import { userInfo } from 'node:os';

/**
 * Lets this account's services start with the computer and outlive its login session. Best effort: false when
 * systemd-logind refused, so the caller can say what the person can do. No terminal is passed on, so logind never asks.
 */
export async function keepUserServicesRunningWithoutLogin(deadlineMs?: number): Promise<boolean> {
  const { buildEnsureCurrentUserLingerCommand, readCurrentUserLingerOutcome } =
    await import('@happier-dev/cli-common/systemTasks/nativeRemoteSshBootstrap');
  const timeout = deadlineMs === undefined ? undefined : Math.max(1, deadlineMs - Date.now());
  const result = spawnBackgroundSync('sh', ['-c', buildEnsureCurrentUserLingerCommand()], {
    stdio: ['ignore', 'pipe', 'ignore'], ...(timeout === undefined ? {} : { timeout }),
  });
  const outcome = readCurrentUserLingerOutcome(String(result.stdout ?? ''));
  return outcome === 'linger_enabled' || outcome === 'linger_not_applicable';
}

export function describeUserServiceLingerRefusal(): string {
  return `Happier stops when you log out and stays offline after a restart until you log in. To keep it running, run: sudo loginctl enable-linger ${userInfo().username}`;
}
