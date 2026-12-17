// @ts-check
import { createWriteStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';

/**
 * Write a new Runner ZIP using the CLI's archive dependency.
 * @param {string} archivePath
 * @param {(archive: import('archiver').ZipArchive) => void} addEntries
 */
export async function writeRunnerReleaseZip(archivePath, addEntries) {
  const { ZipArchive } = await import('archiver');
  const archive = new ZipArchive({ zlib: { level: 9 } });
  addEntries(archive);
  const output = createWriteStream(archivePath, { flags: 'wx', mode: 0o600 });
  await Promise.all([pipeline(archive, output), archive.finalize()]);
}
