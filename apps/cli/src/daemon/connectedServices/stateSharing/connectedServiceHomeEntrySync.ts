import { createAbsolutePathSymlink } from '@happier-dev/plugin-sdk/fs';
import { copyFile, lstat, mkdir, mkdtemp, open, readFile, readdir, realpath, rename, rm, stat } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';

export type ConnectedServiceHomeEntryStat = Awaited<ReturnType<typeof stat>>;

export async function tryLstatConnectedServiceHomeEntry(path: string): Promise<ConnectedServiceHomeEntryStat | null> {
  try {
    return await lstat(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return null;
    throw error;
  }
}

export async function tryStatConnectedServiceHomeEntry(path: string): Promise<ConnectedServiceHomeEntryStat | null> {
  try {
    return await stat(path);
  } catch (error) {
    const err = error as NodeJS.ErrnoException;
    if (err?.code === 'ENOENT') return null;
    throw error;
  }
}

/** A home's own SQLite file, not a link to a shared one. */
export async function isPrivateConnectedServiceHomeDatabase(path: string): Promise<boolean> {
  if (!(await tryLstatConnectedServiceHomeEntry(path))?.isFile()) return false;
  const file = await open(path, 'r');
  try {
    const { buffer, bytesRead } = await file.read(Buffer.alloc(16), 0, 16, 0);
    return buffer.toString('latin1', 0, bytesRead) === 'SQLite format 3\0';
  } finally { await file.close(); }
}

export async function removeLinkedConnectedServiceHomeEntries(
  destinationHome: string,
  entryNames: readonly string[],
): Promise<void> {
  await Promise.all(entryNames.map(async (entryName) => {
    const destinationPath = join(destinationHome, entryName);
    let destinationStat;
    try {
      destinationStat = await lstat(destinationPath);
    } catch (error) {
      const err = error as NodeJS.ErrnoException;
      if (err?.code === 'ENOENT') return;
      throw error;
    }
    if (destinationStat.isSymbolicLink()) {
      await rm(destinationPath, { recursive: true, force: true });
    }
  }));
}

export async function moveConnectedServiceHomeEntryAside(path: string): Promise<void> {
  for (let attempt = 0; ; attempt += 1) {
    const suffix = `.local-${Date.now()}${attempt === 0 ? '' : `-${attempt}`}`;
    try {
      await rename(path, `${path}${suffix}`);
      return;
    } catch (error) {
      const err = error as NodeJS.ErrnoException;
      if (err?.code === 'ENOENT') return;
      if (err?.code === 'EEXIST' || err?.code === 'ENOTEMPTY' || err?.code === 'EISDIR') continue;
      throw error;
    }
  }
}

export async function listDisplacedConnectedServiceHomeDirectories(path: string): Promise<readonly string[]> {
  const parent = dirname(path);
  const prefix = `${basename(path)}.local-`;
  try {
    return (await readdir(parent, { withFileTypes: true }))
      .filter(entry => entry.isDirectory() && entry.name.startsWith(prefix)
        && /^\d+(?:-\d+)?$/.test(entry.name.slice(prefix.length)))
      .map(entry => join(parent, entry.name));
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return [];
    throw error;
  }
}

export async function prepareManagedConnectedServiceHomeDestination(destinationPath: string): Promise<void> {
  let destinationStat;
  try {
    destinationStat = await lstat(destinationPath);
  } catch (error) {
    const err = error as NodeJS.ErrnoException;
    if (err?.code === 'ENOENT') return;
    throw error;
  }
  if (destinationStat.isSymbolicLink()) {
    await rm(destinationPath, { recursive: true, force: true });
    return;
  }
  await moveConnectedServiceHomeEntryAside(destinationPath);
}

export async function isConnectedServiceHomeEntryLinkedToSource(
  sourcePath: string,
  destinationPath: string,
): Promise<boolean> {
  try {
    const destinationStat = await lstat(destinationPath);
    if (destinationStat.isSymbolicLink()) {
      const [sourceRealPath, destinationRealPath] = await Promise.all([realpath(sourcePath), realpath(destinationPath)]);
      return sourceRealPath === destinationRealPath;
    }
    if (!destinationStat.isFile()) return false;
    const sourceStat = await stat(sourcePath);
    return sourceStat.isFile() && sourceStat.ino !== 0
      && sourceStat.ino === destinationStat.ino && sourceStat.dev === destinationStat.dev;
  } catch (error) {
    const err = error as NodeJS.ErrnoException;
    if (err?.code === 'ENOENT') return false;
    throw error;
  }
}

export async function copyConnectedServiceHomeEntry(
  sourcePath: string,
  destinationPath: string,
  options?: Readonly<{ localStateOnly?: boolean; removeMissingDestinationEntries?: boolean; keepExistingFiles?: boolean }>,
): Promise<void> {
  if (options?.localStateOnly && (await tryLstatConnectedServiceHomeEntry(sourcePath))?.isSymbolicLink()) return;
  const sourceStat = await tryStatConnectedServiceHomeEntry(sourcePath);
  if (!sourceStat) {
    // Includes dangling source symlinks. Only copied configuration owns removal of stale copies.
    if (options?.removeMissingDestinationEntries) await rm(destinationPath, { recursive: true, force: true });
    return;
  }
  let destinationStat = await tryLstatConnectedServiceHomeEntry(destinationPath);
  if (destinationStat && (destinationStat.isSymbolicLink() || destinationStat.isDirectory() !== sourceStat.isDirectory())) {
    await prepareManagedConnectedServiceHomeDestination(destinationPath);
    destinationStat = null;
  }

  if (sourceStat.isDirectory()) {
    await mkdir(destinationPath, { recursive: true, mode: Number(sourceStat.mode) });
    const [sourceEntries, destinationEntries] = options?.removeMissingDestinationEntries
      ? await Promise.all([readdir(sourcePath), readdir(destinationPath)])
      : [await readdir(sourcePath), null];
    if (destinationEntries) {
      const sourceNames = new Set(sourceEntries);
      await Promise.all(
        destinationEntries
          .filter((destinationName) => !sourceNames.has(destinationName))
          .map((destinationName) => rm(join(destinationPath, destinationName), { recursive: true, force: true })),
      );
    }
    await Promise.all(
      sourceEntries.map((entryName) =>
        copyConnectedServiceHomeEntry(join(sourcePath, entryName), join(destinationPath, entryName), options),
      ),
    );
    return;
  }
  if (destinationStat?.isFile() && options?.keepExistingFiles) return;
  if (destinationStat?.isFile() && destinationStat.size === sourceStat.size) {
    const [sourceContent, destinationContent] = await Promise.all([readFile(sourcePath), readFile(destinationPath)]);
    if (sourceContent.equals(destinationContent)) return;
  }
  await mkdir(dirname(destinationPath), { recursive: true });
  await copyFile(sourcePath, destinationPath);
}

export async function linkConnectedServiceHomeEntry(
  sourcePath: string,
  destinationPath: string,
  sourceStat: ConnectedServiceHomeEntryStat,
  options?: Readonly<{ replaceManagedDestination?: boolean }>,
): Promise<void> {
  await mkdir(dirname(destinationPath), { recursive: true });
  if (options?.replaceManagedDestination) {
    const scratchRoot = await mkdtemp(`${destinationPath}.happier-config-link-`);
    try {
      const preparedLink = join(scratchRoot, 'entry');
      await createAbsolutePathSymlink({
        sourcePath, destinationPath: preparedLink,
        sourceKind: sourceStat.isDirectory() ? 'directory' : 'file',
      });
      // Only a manifest-owned projection reaches this path. Establish link support before
      // removing it, so copy fallback can refresh the same file/directory without backup churn.
      await rm(destinationPath, { recursive: true, force: true });
      await rename(preparedLink, destinationPath);
    } finally {
      await rm(scratchRoot, { recursive: true, force: true });
    }
    return;
  }
  await createAbsolutePathSymlink({
    sourcePath,
    destinationPath,
    sourceKind: sourceStat.isDirectory() ? 'directory' : 'file',
  });
}
