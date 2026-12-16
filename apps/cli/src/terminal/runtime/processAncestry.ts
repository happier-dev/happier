import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

import psList from 'ps-list';

/** One OS process snapshot, asked whether `pid` runs beneath `ancestor`. */
export type ProcessAncestry = Readonly<{
  descendsFrom(pid: number, ancestor: number): boolean;
}>;

export async function readProcessAncestry(): Promise<ProcessAncestry> {
  const processes = await psList();
  const parents = new Map(processes.map(process => [process.pid, process.ppid]));
  return {
    descendsFrom(pid, ancestor) {
      const seen = new Set<number>();
      while (pid > 1 && !seen.has(pid)) {
        if (pid === ancestor) return true;
        seen.add(pid);
        pid = parents.get(pid) ?? 0;
      }
      return false;
    },
  };
}

/**
 * The process group `pid` belongs to (Unix). A terminal's foreground is a process group, so this is
 * how a process tells whether it, rather than another program, is in front. Null when unknown.
 */
export async function readProcessGroup(pid: number): Promise<number | null> {
  try {
    const { stdout } = await promisify(execFile)('ps', ['-o', 'pgid=', '-p', String(pid)]);
    const group = Number(stdout.trim());
    return Number.isInteger(group) && group > 0 ? group : null;
  } catch {
    return null;
  }
}
