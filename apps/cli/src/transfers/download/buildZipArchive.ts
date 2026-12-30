import { createWriteStream } from 'node:fs';
import { mkdir, readdir, stat, lstat } from 'fs/promises';
import { basename, dirname, join } from 'path';

/** The folder is larger than one archive may be. */
export class ZipArchiveLimitError extends Error {}

function toZipEntryPath(parts: string[]): string {
  return parts.filter(Boolean).join('/').replace(/\\/g, '/');
}

export async function buildZipArchive(input: Readonly<{
  sourcePath: string;
  zipPath: string;
  excludedTopLevelDirs: readonly string[];
  maxEntryCount: number;
  maxTotalBytes: number;
  maxOutputBytes: number;
}>): Promise<void> {
  const { ZipArchive } = await import('archiver');
  await mkdir(dirname(input.zipPath), { recursive: true });

  const archive = new ZipArchive({ zlib: { level: 9 } });
  const output = createWriteStream(input.zipPath);

  const outputClosed = new Promise<void>((resolve) => output.once('close', resolve));
  const closePromise = new Promise<void>((resolvePromise, rejectPromise) => {
    void outputClosed.then(resolvePromise);
    output.on('error', rejectPromise);
    archive.on('warning', (err: unknown) => {
      if ((err as { code?: string } | null)?.code === 'ENOENT') return;
      rejectPromise(err);
    });
    archive.on('error', rejectPromise);
  });
  // Stream errors can arrive while the input tree is still being traversed.
  void closePromise.catch(() => {});

  archive.pipe(output);

  let entryCount = 0;
  let totalBytes = 0;

  const rootName = basename(input.sourcePath);

  const addEntry = (): void => {
    entryCount += 1;
    if (entryCount > input.maxEntryCount) {
      throw new ZipArchiveLimitError('Zip exceeds entry count limit');
    }
  };

  const addFile = async (filePath: string, entryPath: string, knownSizeBytes?: number): Promise<void> => {
    const fileSize = knownSizeBytes ?? (await stat(filePath)).size;
    totalBytes += fileSize;
    if (totalBytes > input.maxTotalBytes) {
      throw new ZipArchiveLimitError('Zip exceeds total input size limit');
    }
    addEntry();
    archive.file(filePath, { name: entryPath });
  };

  const addDirectory = (entryPath: string): void => {
    addEntry();
    archive.append('', { name: `${entryPath}/`, type: 'directory' });
  };

  const walkDir = async (dirPath: string, relPrefix: string): Promise<void> => {
    const entries = await readdir(dirPath, { withFileTypes: true });
    const entriesBeforeWalk = entryCount;
    for (const entry of entries) {
      const name = entry.name;
      if (!name) continue;

      if (dirPath === input.sourcePath && input.excludedTopLevelDirs.includes(name)) {
        continue;
      }

      // Skip symlinks and recurse into directories directly from Dirent when available (avoids redundant lstat).
      if (entry.isSymbolicLink()) continue;

      const fullPath = join(dirPath, name);
      const relPath = relPrefix ? join(relPrefix, name) : name;

      if (entry.isDirectory()) {
        await walkDir(fullPath, relPath);
        continue;
      }

      const linkStats = await lstat(fullPath);
      if (linkStats.isSymbolicLink()) continue;

      if (linkStats.isDirectory()) {
        await walkDir(fullPath, relPath);
        continue;
      }
      if (linkStats.isFile()) {
        const entryPath = toZipEntryPath([rootName, relPath]);
        await addFile(fullPath, entryPath, linkStats.size);
      }
    }
    if (entryCount === entriesBeforeWalk && (rootName || relPrefix)) {
      addDirectory(toZipEntryPath([rootName, relPrefix]));
    }
  };

  try {
    const rootStats = await stat(input.sourcePath);
    if (rootStats.isFile()) {
      await addFile(input.sourcePath, toZipEntryPath([rootName]), rootStats.size);
    } else if (rootStats.isDirectory()) {
      await walkDir(input.sourcePath, '');
    } else {
      throw new Error('Unsupported path type for zip');
    }

    await Promise.all([archive.finalize(), closePromise]);
  } catch (error) {
    archive.abort();
    output.destroy();
    await outputClosed;
    throw error;
  }

  const zipStats = await stat(input.zipPath);
  if (zipStats.size > input.maxOutputBytes) {
    throw new ZipArchiveLimitError('Zip exceeds output size limit');
  }
}
