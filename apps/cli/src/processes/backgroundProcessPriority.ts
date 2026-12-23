import { spawn } from 'node:child_process';
import { availableParallelism, constants as osConstants, setPriority as setOsPriority } from 'node:os';

const MAX_BACKGROUND_SEARCH_THREADS = 2;

export function resolveBackgroundSearchThreadCount(parallelism: number = availableParallelism()): number {
  if (!Number.isFinite(parallelism) || parallelism < 1) return 1;
  return Math.max(1, Math.min(MAX_BACKGROUND_SEARCH_THREADS, Math.floor(parallelism)));
}

export function prepareBackgroundSpawn(input: Readonly<{
  command: string;
  args: readonly string[];
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  resolveExecutable?: (command: string, env: NodeJS.ProcessEnv) => string | null;
}>): Readonly<{ command: string; args: readonly string[] }> {
  const platform = input.platform ?? process.platform;
  if (platform === 'linux' && input.resolveExecutable) {
    // ionice -c 3 -t executes the target in place via execvp in idle I/O class,
    // ignoring ioprio_set failures under restricted sandboxes so searches still run.
    const ionice = input.resolveExecutable('ionice', input.env ?? process.env);
    if (ionice) {
      return {
        command: ionice,
        args: ['-c', '3', '-t', '--', input.command, ...input.args],
      };
    }
  }
  return { command: input.command, args: input.args };
}

export function applyBackgroundChildPriority(
  pid: number | undefined,
  options?: Readonly<{
    platform?: NodeJS.Platform;
    env?: NodeJS.ProcessEnv;
    setPriority?: (pid: number, priority: number) => void;
    resolveExecutable?: (command: string, env: NodeJS.ProcessEnv) => string | null;
    spawnHelper?: typeof spawn;
  }>,
): void {
  if (typeof pid !== 'number' || !Number.isSafeInteger(pid) || pid <= 0) return;
  const platform = options?.platform ?? process.platform;
  const setPriority = options?.setPriority ?? setOsPriority;
  try {
    // Lowers CPU scheduling priority on Linux/macOS (nice +19) and sets
    // IDLE_PRIORITY_CLASS (including background I/O priority) on Windows.
    setPriority(pid, osConstants.priority.PRIORITY_LOW);
  } catch {
    // Best-effort: child may have exited already or OS policy may deny priority changes.
  }
  if (platform === 'darwin') {
    const taskpolicy = options?.resolveExecutable
      ? options.resolveExecutable('taskpolicy', options.env ?? process.env)
      : '/usr/sbin/taskpolicy';
    if (!taskpolicy) return;
    try {
      const helper = (options?.spawnHelper ?? spawn)(taskpolicy, ['-b', '-p', String(pid)], {
        stdio: 'ignore',
        windowsHide: true,
      });
      helper.on('error', () => {});
      helper.unref?.();
    } catch {
      // Best-effort Darwin background disk/CPU QoS.
    }
  }
}
