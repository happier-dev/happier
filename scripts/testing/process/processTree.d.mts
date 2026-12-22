export type SpawnProcessList = (
  command: string,
  args: string[],
  options: Readonly<{
    encoding: 'utf8';
    stdio: ['ignore', 'pipe', 'ignore'];
  }>,
) => Readonly<{ status: number | null; stdout: string }>;

export type SpawnProcessListAsync = (
  command: string,
  args: string[],
  options: Readonly<{
    encoding: 'utf8';
    stdio: ['ignore', 'pipe', 'ignore'];
  }>,
) => Promise<Readonly<{ status: number | null; stdout: string }>>;

export type CollectDescendantPidsOptions = Readonly<{
  platform?: NodeJS.Platform;
  procRoot?: string;
  spawnProcessList?: SpawnProcessList;
}>;

export type CollectDescendantPidsAsyncOptions = Readonly<{
  platform?: NodeJS.Platform;
  procRoot?: string;
  spawnProcessList?: SpawnProcessList;
  spawnProcessListAsync?: SpawnProcessListAsync;
}>;

export type TerminateProcessTreeOptions = Readonly<{
  graceMs?: number;
  pollMs?: number;
  skipAliveCheck?: boolean;
  additionalPids?: number[];
  platform?: NodeJS.Platform;
  procRoot?: string;
  spawnProcessListAsync?: SpawnProcessListAsync;
}>;

export function isProcessAlive(pid: number): boolean;

export function collectDescendantPids(
  rootPid: number,
  options?: CollectDescendantPidsOptions,
): number[];

export function collectDescendantPidsAsync(
  rootPid: number,
  options?: CollectDescendantPidsAsyncOptions,
): Promise<number[]>;

export function terminateProcessTreeByPid(
  pid: number,
  options?: TerminateProcessTreeOptions,
): Promise<void>;
