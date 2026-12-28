import type { ServiceDaemonRestartPlan } from '@/cli/runtime/update/restartServiceDaemonAfterUpdate';
import { configuration } from '@/configuration';
import { stopDaemon } from '@/daemon/controlClient';
import { restartDaemonAndWait } from '@/daemon/restartDaemonAndWait';
import { logger } from '@/ui/logger';
import { readCliToolName } from '@/cli/runtime/publicReleaseChannel';

/** Starts the background service again whose daemon was stopped, through its own command. */
async function startServiceAgain(plan: Extract<ServiceDaemonRestartPlan, { kind: 'restart' }>): Promise<boolean> {
  const [{ buildPlannedServiceCommandEnv }, { spawnHappyCLI }] = await Promise.all([
    import('@/cli/runtime/update/restartServiceDaemonAfterUpdate'), import('@/utils/spawnHappyCLI'),
  ]);
  // The sign-in owns stdout (it may print JSON); the service's own failure reason still reaches stderr.
  const child = spawnHappyCLI(['service', 'start'], { stdio: ['ignore', 'ignore', 'inherit'], env: buildPlannedServiceCommandEnv(plan) });
  return await new Promise<boolean>(resolve => {
    child.once('exit', code => resolve(code === 0));
    child.once('error', () => resolve(false));
  });
}

/**
 * A running daemon still holds the sign-in that is being replaced, so it stops first. The returned call starts it again,
 * only if it was running, and answers false when it did not come back. Call it on failure too: the computer may be
 * reachable only through its daemon. A daemon of the background service comes back through that service, so the service
 * keeps supervising it; any other one, or a service that can't be started, comes back detached.
 *
 * Cancelling can't take back a stop the daemon was already asked for. The stop therefore settles first, and a cancelled
 * sign-in gets its daemon back before the cancellation is thrown, because its caller never receives the returned call.
 */
export async function stopDaemonForNewSignIn(signal?: AbortSignal): Promise<() => Promise<boolean>> {
  const { evaluateCurrentDaemonOwner } = await import('@/daemon/ownership/evaluateCurrentDaemonOwner');
  const owner = await evaluateCurrentDaemonOwner();
  const service = owner.kind !== 'none' && owner.owner.serviceManaged === true
    ? (await import('@/cli/runtime/update/restartServiceDaemonAfterUpdate')).planServiceDaemonRestartAfterUpdate({
      channel: configuration.publicReleaseRing, ownerBeforeUpdate: owner }) : null;
  signal?.throwIfAborted();
  const stopped = await stopDaemon();
  const startAgain = async () => {
    if (stopped.status !== 'stopped') return true;
    if (service?.kind === 'restart' && await startServiceAgain(service).catch(() => false)) return true;
    return (await restartDaemonAndWait().catch(() => ({ ok: false }))).ok;
  };
  if (signal?.aborted) {
    if (!await startAgain()) logger.warn(`[AUTH] The daemon did not restart after the cancelled sign-in. Run: ${readCliToolName()} daemon start`);
    signal.throwIfAborted();
  }
  return startAgain;
}
