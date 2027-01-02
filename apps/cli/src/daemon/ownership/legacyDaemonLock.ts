import { parseDaemonLockSnapshot, probeProcessLiveness } from '@happier-dev/cli-common/process';

import { readJsonOwnerFileLockSnapshot } from '@/utils/fs/jsonOwnerFileLock';

export type DaemonLockFileSnapshot = NonNullable<Awaited<ReturnType<typeof readJsonOwnerFileLockSnapshot>>>;

/** A bare PID cannot prove ownership. A process born after these lock bytes were written cannot have written them. */
export async function legacyDaemonLockProvesPidReuse(
  pid: number,
  lock: string | DaemonLockFileSnapshot | null,
): Promise<boolean> {
  const file = typeof lock === 'string' ? await readJsonOwnerFileLockSnapshot(lock) : lock;
  if (!file || !Number.isFinite(file.mtimeMs) || file.mtimeMs <= 0) return false;
  const snapshot = parseDaemonLockSnapshot(file.raw);
  if (snapshot.record || snapshot.pid !== pid || probeProcessLiveness(pid) !== 'alive') return false;
  const birth = await readProcessBirthWallTimeLowerBoundMs(pid);
  return birth !== undefined && Number.isSafeInteger(birth) && birth > file.mtimeMs;
}

/**
 * Lower bound on the birth's wall time for comparison with a file timestamp.
 * The persisted generation ID itself stays in the platform's native clock.
 */
async function readProcessBirthWallTimeLowerBoundMs(pid: number): Promise<number | undefined> {
  const { readProcessIdentityByPid } = await import('../processIdentity');
  const identity = await readProcessIdentityByPid(pid, { fields: [] });
  if (identity?.processStartTimeMs === undefined) return undefined;
  const start = identity.processStartTimeMs;
  if (process.platform === 'linux') {
    const { readProcessOwnershipBootTimeMs } = await import('../processes/roots/listHappierProcessRoots');
    const boot = await readProcessOwnershipBootTimeMs();
    // Both boot seconds and process USER_HZ ticks round down.
    return boot === undefined ? undefined : boot + start;
  }
  if (process.platform === 'darwin') {
    const { parseProcessCustodyStartIdentity } = await import('@/subprocess/supervision/processCustody');
    const native = parseProcessCustodyStartIdentity(identity.censusRow?.start.native ?? '');
    return native?.kind === 'darwin-proc' && native.pid === pid
      ? native.sec * 1000 + Math.floor(native.usec / 1000)
      : start;
  }
  return start;
}
