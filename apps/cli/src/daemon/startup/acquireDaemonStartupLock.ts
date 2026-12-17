import { configuration } from '@/configuration';
import { acquireDaemonLock, inspectDaemonLockOwner, readDaemonState } from '@/persistence';
import { inspectPublishedDaemonPresence } from '../controlLiveness';

/** Compatibility and startup progress do not establish that an incumbent owns the daemon. */
export async function getDaemonStartupOwnerVerificationFailure() {
  const state = await readDaemonState();
  if (state?.controlToken) {
    const presence = await inspectPublishedDaemonPresence(state);
    if (presence.status === 'running' && presence.controlVerified) return null;
  }

  const owner = await inspectDaemonLockOwner();
  if (owner.status === 'starting' && owner.evidence === 'classified') return null;

  const recovery = owner.status === 'starting'
    ? ` ${configuration.daemonLockFile} names process ${owner.pid}. Check that no other Happier daemon is running, then delete that file and start the daemon again.`
    : '';
  return {
    error: 'owner_unverified' as const,
    message: `Unable to verify the existing daemon lock owner. Daemon startup was blocked.${recovery}`,
  };
}

/** A null result means an incumbent established ownership while startup waited for the lock. */
export async function acquireDaemonStartupLock(): ReturnType<typeof acquireDaemonLock> {
  const lock = await acquireDaemonLock(5, 200);
  if (lock) return lock;

  const failure = await getDaemonStartupOwnerVerificationFailure();
  if (!failure) return null;

  process.stderr.write(failure.message + '\n');
  throw new Error(failure.message);
}
