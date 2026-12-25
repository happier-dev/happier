import { Worker, workerData } from 'node:worker_threads';
import { removeOwnedDirectorySync } from './fs.mjs';

/** `removeOwnedDirectorySync` in a thread of its own, for a launcher that forwards its Stack's connections meanwhile. Of
 * 120,000 entries that call holds them for 3.7 s and `fs.promises.rm` for 1.4 s, this one for 15 ms. */
export async function removeOwnedDirectory(directory, options) {
  await new Promise((resolve, reject) => {
    // The caller's own preloads (a launcher's lifeline) belong to the caller.
    const worker = new Worker(new URL(import.meta.url), { workerData: { removeOwnedDirectory: [directory, options] }, execArgv: [] });
    worker.once('error', reject);
    worker.once('exit', code => code ? reject(new Error(`[fs] deleting ${directory} stopped (code=${code})`)) : resolve());
  });
}
if (workerData?.removeOwnedDirectory) removeOwnedDirectorySync(...workerData.removeOwnedDirectory);
