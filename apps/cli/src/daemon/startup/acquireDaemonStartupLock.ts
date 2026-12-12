import { acquireDaemonLock, readDaemonState } from '@/persistence';
import { inspectDaemonLockStartupProgress, inspectPublishedDaemonPresence } from '../controlClient';

/** Compatibility and startup progress do not establish that an incumbent owns the daemon. */
export async function getDaemonStartupOwnerVerificationFailure() {
  const state = await readDaemonState();
  if (state?.controlToken) {
    const presence = await inspectPublishedDaemonPresence(state);
    if (presence.status === 'running' && presence.controlVerified) return null;
  }

  const owner = await inspectDaemonLockStartupProgress(undefined, { requireConfirmedOwner: true });
  if (owner?.status === 'starting') return null;

  return {
    error: 'owner_unverified',
    message: 'Unable to verify the existing daemon lock owner. Daemon startup was blocked.',
  } as const;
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
