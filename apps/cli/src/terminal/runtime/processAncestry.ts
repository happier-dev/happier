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
