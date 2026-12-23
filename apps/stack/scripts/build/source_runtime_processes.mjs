import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { observeHistoricalTempProcessReferences } from '../utils/dev_targets/historical_temp_roots.mjs';
import { runCapture } from '../utils/proc/proc.mjs';
import { linuxProcesses } from '../utils/proc/process_pathnames.mjs';

/** The source retention owner observes actual commands, including detached Session hosts.
 * Unavailable observation retains lazy-loadable runtime files. */
export async function readSourceRuntimeProcessCommands() {
  let liveCommands = '';
  try {
    if (process.platform === 'win32') return null; // No authoritative process command observation here.
    if (process.platform === 'linux') {
      for (const { root } of linuxProcesses('/proc', process.getuid())) {
        try {
          liveCommands += '\n' + await readFile(join(root, 'cmdline'), 'utf8');
        } catch (error) {
          // A process can exit between readdir and the procfs reads.
          if (error.code !== 'ENOENT' && error.code !== 'ESRCH') throw error;
        }
      }
    } else liveCommands = await runCapture('ps', ['-ax', '-o', 'command=']);
  } catch (error) {
    console.error(`[source-runtime] retaining source runtimes: live process observation unavailable (${error.code ?? error.message})`);
    return null;
  }
  return liveCommands;
}

export async function observeSourceRuntimePaths() {
  try {
    return await observeHistoricalTempProcessReferences('/proc', process.getuid(), { pathnamesOnly: true });
  } catch (error) {
    console.error(`[source-bundle] retaining shared runtimes and revision trees: ${error.message}`);
    return null;
  }
}
