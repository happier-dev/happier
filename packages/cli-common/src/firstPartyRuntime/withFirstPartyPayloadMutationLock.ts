import { lstat, mkdir, readFile, unlink } from 'node:fs/promises';

import type { FirstPartyInstallLayout } from './installLayout.js';
import { FIRST_PARTY_MUTATION_LOCK_SUFFIX } from './installLayoutContract.js';

type ProperLockfileRelease = () => Promise<void>;
type ProperLockfileApi = Readonly<{
  lock: (
    path: string,
    options: Readonly<{
      lockfilePath: string;
      onCompromised: (error: Error) => void;
      realpath: boolean;
      retries: Readonly<{
        factor: number;
        maxTimeout: number;
        minTimeout: number;
        retries: number;
      }>;
      stale: number;
      update: number;
    }>,
  ) => Promise<ProperLockfileRelease>;
}>;

const PAYLOAD_MUTATION_LOCK_STALE_MS = 10 * 60_000;
const PAYLOAD_MUTATION_LOCK_UPDATE_MS = 30_000;
/**
 * Four missed refreshes mean the holder is gone. Below the retry window, so repeating an install or
 * update that was killed takes over instead of failing.
 */
const REFRESHED_MUTATION_LOCK_STALE_MS = 4 * PAYLOAD_MUTATION_LOCK_UPDATE_MS;

export class FirstPartyPayloadMutationLockError extends Error {
  readonly code: 'FIRST_PARTY_PAYLOAD_MUTATION_LOCK_COMPROMISED' | 'FIRST_PARTY_PAYLOAD_MUTATION_LOCK_RELEASE_FAILED';

  constructor(params: Readonly<{
    code: FirstPartyPayloadMutationLockError['code'];
    message: string;
    cause: unknown;
  }>) {
    super(params.message, { cause: params.cause });
    this.name = 'FirstPartyPayloadMutationLockError';
    this.code = params.code;
  }
}

export async function withFirstPartyPayloadMutationLock<T>(params: Readonly<{
  operation: () => Promise<T>;
  /** A release that failed after the mutation completed; the default reports it on stderr. */
  onReleaseFailure?: (error: unknown) => void;
}> & (
  | Readonly<{ layout: FirstPartyInstallLayout }>
  | Readonly<{ installRoot: string; lockParentDir: string;
    /** The shell installers never take this root's lock, and they are the only holders that don't refresh it. */
    everyHolderRefreshes?: true;
  }>
)): Promise<T> {
  // `proper-lockfile` is CommonJS and ships no declarations. Load it only for the
  // mutation path so unrelated consumers of the first-party-runtime barrel stay side-effect-free.
  const installRoot = 'layout' in params ? params.layout.installRoot : params.installRoot;
  const lockParentDir = 'layout' in params ? params.layout.happyHomeDir : params.lockParentDir;
  return await withProperLockfile({
    target: installRoot,
    lockfilePath: `${installRoot}${FIRST_PARTY_MUTATION_LOCK_SUFFIX}`,
    lockParentDir,
    staleMs: 'everyHolderRefreshes' in params ? REFRESHED_MUTATION_LOCK_STALE_MS : PAYLOAD_MUTATION_LOCK_STALE_MS,
    operation: params.operation,
    onReleaseFailure: params.onReleaseFailure,
  });
}

/**
 * The home-wide activation owner (plan R13 d/f): the command shims in `<home>/bin`, the
 * default-channel record and an update transaction's set-aside launchers are shared by every
 * channel's install, so every activation that writes them — and an update transaction from capture
 * to commit or restore — holds this one lock (`<home>/first-party-activation.lock`), always inside
 * its install root's own lock (root → activation, never the reverse).
 */
export async function withFirstPartyActivationLock<T>(params: Readonly<{
  /** `resolveFirstPartyActivationLockTarget(layout)`: `<home>/first-party-activation`. */
  activationLockTarget: string;
  happyHomeDir: string;
  operation: () => Promise<T>;
  onReleaseFailure?: (error: unknown) => void;
}>): Promise<T> {
  return await withProperLockfile({
    target: params.activationLockTarget,
    lockfilePath: `${params.activationLockTarget}.lock`,
    lockParentDir: params.happyHomeDir,
    staleMs: PAYLOAD_MUTATION_LOCK_STALE_MS,
    operation: params.operation,
    onReleaseFailure: params.onReleaseFailure,
  });
}

/** Whether a lock attempt gave up because another process holds it (proper-lockfile `ELOCKED`). */
export function isFirstPartyLockHeldError(error: unknown): boolean {
  return Boolean(error && typeof error === 'object' && (error as { code?: unknown }).code === 'ELOCKED');
}

function reportReleaseFailure(error: unknown): void {
  const cause = error instanceof Error && error.cause instanceof Error ? ` (${error.cause.message})` : '';
  process.stderr.write(`[happier] ${error instanceof Error ? error.message : String(error)}${cause}\n`);
}

async function readLockEntry(path: string) {
  return await lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
}

async function isReleasedLockHolderGone(path: string): Promise<boolean> {
  const owner: unknown = await readFile(path, 'utf8').then(
    (raw) => {
      try {
        return JSON.parse(raw) as unknown;
      } catch {
        return null;
      }
    },
    () => null,
  );
  if (!owner || typeof owner !== 'object' || !('pid' in owner) || typeof owner.pid !== 'number'
    || !('token' in owner) || typeof owner.token !== 'string' || !('acquiredAt' in owner)
    || typeof owner.acquiredAt !== 'number') return false;

  const { observeProcessLivenessSync } = await import('../../processInstance.mjs');
  const observed = observeProcessLivenessSync(owner.pid);
  return observed.status === 'dead' && observed.reason !== 'invalid_pid';
}

async function reclaimReleasedLockFile(path: string, staleMs: number): Promise<void> {
  const original = await readLockEntry(path);
  if (!original?.isFile()) return;

  // Released 0.2 published a PID record here. The 0.3 lock is a directory at the same path.
  const mayReclaim = Date.now() - original.mtimeMs > staleMs || await isReleasedLockHolderGone(path);
  const current = await readLockEntry(path);
  if (!current || current.isDirectory()) return;
  if (!mayReclaim || !current.isFile() || original.dev !== current.dev || original.ino !== current.ino) {
    throw Object.assign(new Error('The previous installer still holds the lock.'), { code: 'ELOCKED' });
  }

  try {
    await unlink(path);
  } catch (error) {
    // Another installer may have removed the file and acquired a directory in our place.
    const successor = await readLockEntry(path);
    if (successor && !successor.isDirectory()) throw error;
  }
}

async function withProperLockfile<T>(params: Readonly<{
  target: string;
  lockfilePath: string;
  lockParentDir: string;
  staleMs: number;
  operation: () => Promise<T>;
  onReleaseFailure?: (error: unknown) => void;
}>): Promise<T> {
  // Keep this dependency lazy so importing the first-party-runtime barrel does not activate
  // the mutation lock implementation. Bun can statically include this package in compiled
  // binaries, unlike a package reached only through createRequire().
  // @ts-expect-error proper-lockfile is CommonJS and ships no declarations; the interop shape is normalized below.
  const loadedProperLockfile: unknown = await import('proper-lockfile');
  const properLockfile = (
    loadedProperLockfile && typeof loadedProperLockfile === 'object' && 'default' in loadedProperLockfile
      ? loadedProperLockfile.default
      : loadedProperLockfile
  ) as ProperLockfileApi;
  const installRoot = params.target;
  const lockfilePath = params.lockfilePath;
  await mkdir(params.lockParentDir, { recursive: true });
  let compromisedError: Error | null = null;
  const release = await reclaimReleasedLockFile(lockfilePath, params.staleMs).then(() =>
    properLockfile.lock(installRoot, {
      lockfilePath,
      realpath: false,
      stale: params.staleMs,
      update: PAYLOAD_MUTATION_LOCK_UPDATE_MS,
      retries: {
        retries: 600,
        factor: 1.1,
        minTimeout: 25,
        maxTimeout: 250,
      },
      onCompromised: (error) => {
        compromisedError = error;
      },
    }),
  ).catch((error: unknown) => {
    if (!isFirstPartyLockHeldError(error)) throw error;
    throw Object.assign(new Error(
      'Another install or update on this machine is still running, or was interrupted a few minutes ago; nothing was changed. Try again in a few minutes.',
      { cause: error },
    ), { code: 'ELOCKED' });
  });

  let outcome:
    | Readonly<{ ok: true; value: T }>
    | Readonly<{ error: unknown; ok: false }>
    | null = null;
  try {
    const value = await params.operation();
    if (compromisedError) {
      throw new FirstPartyPayloadMutationLockError({
        code: 'FIRST_PARTY_PAYLOAD_MUTATION_LOCK_COMPROMISED',
        message: `First-party payload mutation lock was compromised for '${installRoot}'.`,
        cause: compromisedError,
      });
    }
    outcome = { ok: true, value };
  } catch (error) {
    outcome = { error, ok: false };
  }

  try {
    await release();
  } catch (releaseError) {
    const wrappedReleaseError = new FirstPartyPayloadMutationLockError({
      code: 'FIRST_PARTY_PAYLOAD_MUTATION_LOCK_RELEASE_FAILED',
      message: `First-party payload mutation lock could not be released for '${installRoot}'.`,
      cause: releaseError,
    });
    if (outcome && !outcome.ok) {
      throw new AggregateError(
        [outcome.error, wrappedReleaseError],
        'First-party payload mutation and lock release both failed.',
      );
    }
    // The mutation completed (and was not compromised): releasing is cleanup. It never replaces
    // that outcome; it is reported as the diagnostic it is, and proper-lockfile reclaims the stale
    // lock after its staleness window.
    (params.onReleaseFailure ?? reportReleaseFailure)(wrappedReleaseError);
  }

  if (!outcome) {
    throw new Error('First-party payload mutation completed without an outcome.');
  }
  if (!outcome.ok) {
    throw outcome.error;
  }
  return outcome.value;
}
