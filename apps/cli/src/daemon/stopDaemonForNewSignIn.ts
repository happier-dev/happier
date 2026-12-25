import { stopDaemon } from '@/daemon/controlClient';
import { restartDaemonAndWait } from '@/daemon/restartDaemonAndWait';

/**
 * A running daemon still holds the sign-in that is being replaced, so it stops first. The returned call starts it again,
 * only if it was running, and answers false when it did not come back. Call it on failure too: the computer may be
 * reachable only through its daemon.
 */
export async function stopDaemonForNewSignIn(signal?: AbortSignal): Promise<() => Promise<boolean>> {
  const stopped = await stopDaemon({ ...(signal ? { signal } : {}) });
  return async () => stopped.status !== 'stopped' || (await restartDaemonAndWait().catch(() => ({ ok: false }))).ok;
}
