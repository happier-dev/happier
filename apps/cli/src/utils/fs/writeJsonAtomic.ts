/**
 * Atomic file writer
 *
 * Used for replacing durable files so consumers never read partially-written content.
 */

import { mkdir, link, rename, unlink, writeFile, chmod, open, stat, lstat, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const WINDOWS_RENAME_MAX_ATTEMPTS = 5;
const WINDOWS_RENAME_RETRY_DELAY_MS = 10;

async function bestEffortChmod0600(path: string): Promise<void> {
  if (process.platform === 'win32') return;
  await chmod(path, 0o600).catch(() => {});
}

function isRetryableWindowsRenameError(error: unknown): boolean {
  if (process.platform !== 'win32') return false;
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return code === 'EBUSY' || code === 'EEXIST' || code === 'EPERM';
}

export async function renameWithWindowsRetries(
  sourcePath: string,
  destinationPath: string,
  beforeAttempt?: () => void,
  prepareAttempt?: () => Promise<void>,
): Promise<void> {
  for (let attempt = 1; attempt <= WINDOWS_RENAME_MAX_ATTEMPTS; attempt += 1) {
    try {
      if (prepareAttempt) await prepareAttempt();
      beforeAttempt?.();
      await rename(sourcePath, destinationPath);
      return;
    } catch (error) {
      if (!isRetryableWindowsRenameError(error) || attempt === WINDOWS_RENAME_MAX_ATTEMPTS) {
        throw error;
      }
      await delay(WINDOWS_RENAME_RETRY_DELAY_MS * attempt);
    }
  }
}

export async function writeFileAtomically(input: Readonly<{
  path: string;
  writeTemporaryFile: (temporaryPath: string) => Promise<void>;
  /** Synchronous currentness fence immediately before publication. */
  beforeCommit?: () => void;
  /** Await caller authority after staging, before the synchronous publication fence. */
  prepareCommit?: () => Promise<void>;
  /** Workspace replacements retain permission bits; durable private stores stay 0600. */
  mode?: 'preserve';
  /** Publish the staged bytes only if the destination has no directory entry. */
  createOnly?: true;
  /** Flush staged bytes before the currentness fence and publication. */
  fsync?: boolean;
}>): Promise<'published' | 'destination_exists'> {
  const path = input.path;
  const dir = dirname(path);
  await mkdir(dir, { recursive: true });
  const tmpPath = join(dir, `.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}.json`);
  try {
    await input.writeTemporaryFile(tmpPath);
    // Acquire the writable descriptor before retaining a read-only destination mode.
    const staged = input.fsync ? await open(tmpPath, 'r+') : null;
    try {
      if (input.mode === 'preserve') {
        const destination = input.createOnly ? null : await stat(path).catch((error: unknown) => {
          if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return null;
          throw error;
        });
        if (destination && process.platform !== 'win32') await chmod(tmpPath, destination.mode & 0o7777);
      } else {
        await bestEffortChmod0600(tmpPath);
      }
      await staged?.sync();
    } finally {
      await staged?.close();
    }
    if (input.createOnly) {
      await input.prepareCommit?.();
      input.beforeCommit?.();
      try {
        await link(tmpPath, path);
      } catch (error) {
        if ((error as NodeJS.ErrnoException)?.code !== 'EEXIST') throw error;
        await unlink(tmpPath).catch(() => {});
        return 'destination_exists';
      }
      await unlink(tmpPath).catch(() => {});
    } else {
      await renameWithWindowsRetries(tmpPath, path, input.beforeCommit, input.prepareCommit);
    }
    if (input.mode !== 'preserve') await bestEffortChmod0600(path);
    return 'published';
  } catch (error) {
    await unlink(tmpPath).catch(() => {});
    throw error;
  }
}

async function isUnchangedPrivateRegularFile(path: string, expected: string | Uint8Array): Promise<boolean> {
  try {
    const info = await lstat(path);
    if (!info.isFile()) return false;
    if (process.platform !== 'win32' && (info.mode & 0o077) !== 0) return false;
    if (typeof expected === 'string') {
      if (info.size !== Buffer.byteLength(expected, 'utf8')) return false;
      return (await readFile(path, 'utf8')) === expected;
    }
    if (info.size !== expected.byteLength) return false;
    const existing = await readFile(path);
    return existing.byteLength === expected.byteLength && Buffer.compare(existing, expected) === 0;
  } catch {
    return false;
  }
}

export async function writeBytesAtomic(path: string, value: Uint8Array): Promise<void> {
  if (await isUnchangedPrivateRegularFile(path, value)) return;
  await writeFileAtomically({
    path,
    writeTemporaryFile: async (temporaryPath) => {
      await writeFile(temporaryPath, value, { mode: 0o600 });
    },
  });
}

export async function writeJsonAtomic(path: string, value: unknown): Promise<void> {
  const serialized = JSON.stringify(value, null, 2);
  if (await isUnchangedPrivateRegularFile(path, serialized)) return;
  await writeFileAtomically({
    path,
    writeTemporaryFile: async (temporaryPath) => {
      await writeFile(temporaryPath, serialized, { mode: 0o600 });
    },
  });
}
