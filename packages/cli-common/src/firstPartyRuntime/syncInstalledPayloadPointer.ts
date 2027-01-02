import { randomUUID } from 'node:crypto';
import { lstat, mkdir, readlink, rename, rm, symlink } from 'node:fs/promises';
import { basename, dirname, join, relative, resolve } from 'node:path';

import type { FirstPartyInstallLayout } from './installLayout.js';
import { replaceRuntimePayloadTree } from './copyRuntimePayloadTree.js';
import { publishRuntimeFile } from './publishRuntimeFile.js';

function isMissingPathError(error: unknown): boolean {
  return typeof error === 'object'
    && error != null
    && 'code' in error
    && error.code === 'ENOENT';
}

async function replaceWindowsJunction(params: Readonly<{
  linkPath: string;
  target: string;
  type: Parameters<typeof symlink>[2];
}>): Promise<void> {
  const linkPath = params.linkPath;
  const linkParent = dirname(linkPath);
  const linkBasename = basename(linkPath);
  const tempPath = join(linkParent, `.${linkBasename}.tmp-${process.pid}-${randomUUID()}`);
  const backupPath = join(linkParent, `.${linkBasename}.bak-${process.pid}-${randomUUID()}`);
  const linkExisted = await lstat(linkPath).then(() => true).catch(() => false);

  await rm(tempPath, { recursive: true, force: true });
  await rm(backupPath, { recursive: true, force: true });
  await mkdir(linkParent, { recursive: true });

  try {
    await symlink(params.target, tempPath, params.type);

    if (linkExisted) {
      await rename(linkPath, backupPath).catch((error) => {
        if (isMissingPathError(error)) {
          return;
        }
        throw error;
      });
    }

    await rename(tempPath, linkPath);

    if (linkExisted) {
      await rm(backupPath, { recursive: true, force: true });
    }
  } catch (error) {
    await rm(tempPath, { recursive: true, force: true }).catch(() => undefined);

    const backupExists = await lstat(backupPath).then(() => true).catch(() => false);
    if (backupExists) {
      const linkStillExists = await lstat(linkPath).then(() => true).catch(() => false);
      if (!linkStillExists) {
        await rename(backupPath, linkPath).catch(() => undefined);
      }
    }

    throw error;
  }
}

// The install mutation lock serializes conversion and recovery of this one sibling.
function directoryBackupPath(pointerPath: string): string {
  return join(dirname(pointerPath), `.${basename(pointerPath)}.directory-rollback`);
}

async function readEntry(path: string) {
  return await lstat(path).catch((error: unknown) => {
    if (isMissingPathError(error)) return null;
    throw error;
  });
}

export async function isInstalledPayloadPointerDirectory(pointerPath: string): Promise<boolean> {
  return process.platform !== 'win32' && (await readEntry(pointerPath))?.isDirectory() === true;
}

export async function recoverInterruptedPayloadPointerDirectory(pointerPath: string): Promise<void> {
  if (process.platform === 'win32' || await readEntry(pointerPath)) return;
  const backupPath = directoryBackupPath(pointerPath);
  if (await isInstalledPayloadPointerDirectory(backupPath)) await rename(backupPath, pointerPath);
}

export async function restoreInstalledPayloadPointerDirectory(pointerPath: string): Promise<void> {
  if (await isInstalledPayloadPointerDirectory(pointerPath)) return;
  const backupPath = directoryBackupPath(pointerPath);
  if (!(await isInstalledPayloadPointerDirectory(backupPath))) {
    throw new Error(`The prior payload directory for '${pointerPath}' is missing.`);
  }
  await rm(pointerPath, { force: true });
  await rename(backupPath, pointerPath);
}

export async function discardInstalledPayloadPointerDirectory(pointerPath: string): Promise<void> {
  if (process.platform === 'win32') return;
  const backupPath = directoryBackupPath(pointerPath);
  if (await isInstalledPayloadPointerDirectory(backupPath)) await rm(backupPath, { recursive: true, force: true });
}

export async function setAsideInstalledPayloadPointerDirectory(pointerPath: string): Promise<void> {
  const backupPath = directoryBackupPath(pointerPath);
  if (await readEntry(backupPath)) throw new Error(`The prior payload directory '${backupPath}' is already set aside.`);
  await rename(pointerPath, backupPath);
}

export async function syncInstalledPayloadPointer(params: Readonly<{
  layout: FirstPartyInstallLayout;
  pointerPath: string;
  versionPath: string;
  retainReplacedDirectory?: boolean;
}>): Promise<void> {
  if (process.platform === 'win32') {
    try {
      await replaceWindowsJunction({
        linkPath: params.pointerPath,
        target: params.versionPath,
        type: 'junction',
      });
      return;
    } catch {
      await replaceRuntimePayloadTree({
        sourcePath: params.versionPath,
        destinationPath: params.pointerPath,
      });
    }
    return;
  }

  const relativeTarget = relative(params.layout.installRoot, params.versionPath);
  let directoryMoved = false;
  try {
    await publishRuntimeFile(params.pointerPath, async (path) => {
      await symlink(relativeTarget, path, 'dir');
      if (await isInstalledPayloadPointerDirectory(params.pointerPath)) {
        await setAsideInstalledPayloadPointerDirectory(params.pointerPath);
        directoryMoved = true;
      }
    });
  } catch (error) {
    if (directoryMoved) {
      try {
        await restoreInstalledPayloadPointerDirectory(params.pointerPath);
      } catch (restoreError) {
        throw new AggregateError([error, restoreError], `Could not publish or restore '${params.pointerPath}'.`);
      }
    }
    throw error;
  }
  if (directoryMoved && !params.retainReplacedDirectory) {
    await discardInstalledPayloadPointerDirectory(params.pointerPath);
  }
}

/** On POSIX the live link and the marker can straddle an interrupted publication. */
export async function readInstalledPayloadPointerVersionId(
  layout: FirstPartyInstallLayout,
  pointerPath: string,
): Promise<string | null> {
  if (process.platform === 'win32') return null;
  try {
    const target = resolve(dirname(pointerPath), await readlink(pointerPath));
    return dirname(target) === resolve(layout.versionsDir) ? basename(target) : null;
  } catch (error) {
    if (isMissingPathError(error) || (error as NodeJS.ErrnoException).code === 'EINVAL') return null;
    throw error;
  }
}
