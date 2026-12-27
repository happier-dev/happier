import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

import psList from 'ps-list';

/** One OS process snapshot, asked whether `pid` runs beneath `ancestor`. */
export type ProcessAncestry = Readonly<{
  descendsFrom(pid: number, ancestor: number): boolean;
  processGroupInAncestorTerminal(pid: number, ancestor: number): number | null;
  isForegroundProcessGroup(pid: number, group: number): boolean;
}>;

type ProcessTopology = Readonly<{
  pid: number;
  ppid: number;
  group?: number;
  foregroundGroup?: number;
  tty?: string;
}>;

async function readPosixProcessTopology(): Promise<readonly ProcessTopology[]> {
  // Only process topology is needed. Reading full command lines can exceed the
  // process listing buffer and needlessly collects other processes' arguments.
  const { stdout } = await promisify(execFile)('ps', ['-ax', '-o', 'pid=', '-o', 'ppid=', '-o', 'pgid=', '-o', 'tpgid=', '-o', 'tty=']);
  return stdout.trim().split('\n').flatMap((line) => {
    const [pid, ppid, group, foregroundGroup, tty] = line.trim().split(/\s+/);
    if (!pid || !ppid) return [];
    return [{ pid: Number(pid), ppid: Number(ppid), group: Number(group), foregroundGroup: Number(foregroundGroup), tty }];
  });
}

export async function readProcessAncestry(): Promise<ProcessAncestry> {
  const processes = process.platform === 'win32' ? await psList() : await readPosixProcessTopology();
  const byPid = new Map<number, ProcessTopology>(processes.map(process => [process.pid, process]));
  const descendsFrom = (pid: number, ancestor: number): boolean => {
    const seen = new Set<number>();
    while (pid > 1 && !seen.has(pid)) {
      if (pid === ancestor) return true;
      seen.add(pid);
      pid = byPid.get(pid)?.ppid ?? 0;
    }
    return false;
  };
  return {
    descendsFrom,
    isForegroundProcessGroup(pid, group) {
      const current = byPid.get(pid);
      return group > 0 && current?.group === group && current.foregroundGroup === group;
    },
    processGroupInAncestorTerminal(pid, ancestor) {
      const current = byPid.get(pid);
      const root = byPid.get(ancestor);
      if (!current?.tty || /^[?-]+$/.test(current.tty) || current.tty !== root?.tty) return null;
      const { group } = current;
      if (!group || !Number.isSafeInteger(group) || group < 1 || group !== current.foregroundGroup) return null;
      // When launched from a shell, suspend/resume applies only to the runner's own job.
      if (pid !== ancestor && group === root.group) return null;
      return descendsFrom(pid, ancestor) ? group : null;
    },
  };
}
