import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

import psList from 'ps-list';

/** One OS process snapshot, asked whether `pid` runs beneath `ancestor`. */
export type ProcessAncestry = Readonly<{
  descendsFrom(pid: number, ancestor: number): boolean;
  processGroupInAncestorTerminal(pid: number, ancestor: number): number | null;
}>;

type ProcessTopology = Readonly<{
  pid: number;
  ppid: number;
  group?: number;
  tty?: string;
}>;

async function readPosixProcessTopology(): Promise<readonly ProcessTopology[]> {
  // Only process topology is needed. Reading full command lines can exceed the
  // process listing buffer and needlessly collects other processes' arguments.
  const { stdout } = await promisify(execFile)('ps', ['-ax', '-o', 'pid=', '-o', 'ppid=', '-o', 'pgid=', '-o', 'tty=']);
  return stdout.trim().split('\n').flatMap((line) => {
    const [pid, ppid, group, tty] = line.trim().split(/\s+/);
    if (!pid || !ppid) return [];
    return [{ pid: Number(pid), ppid: Number(ppid), group: Number(group), tty }];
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
    processGroupInAncestorTerminal(pid, ancestor) {
      const current = byPid.get(pid);
      if (!current?.tty || /^[?-]+$/.test(current.tty) || current.tty !== byPid.get(ancestor)?.tty) return null;
      const { group } = current;
      return group && Number.isSafeInteger(group) && group > 0 && descendsFrom(pid, ancestor) ? group : null;
    },
  };
}
