import { spawnSync } from 'node:child_process';

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error: any) {
    if (error?.code === 'ESRCH') return false;
    return true;
  }
}

function tryKillPid(pid: number, signal: NodeJS.Signals): boolean {
  try {
    process.kill(pid, signal);
    return true;
  } catch (error: any) {
    if (error?.code === 'ESRCH') return true;
    return false;
  }
}

function taskkillTree(pid: number): boolean {
  const command = process.env.COMSPEC || 'cmd.exe';
  const result = spawnSync(command, ['/d', '/s', '/c', `taskkill /PID ${pid} /T /F`], {
    stdio: 'ignore',
  });
  return (result.status ?? 1) === 0;
}

type ProcessEntry = {
  pid: number;
  ppid: number;
  pgid: number;
};

type SpawnProcessList = (
  command: string,
  args: string[],
  options: Readonly<{
    encoding: 'utf8';
    stdio: ['ignore', 'pipe', 'ignore'];
  }>,
) => Readonly<{ status: number | null; stdout: string }>;

const WINDOWS_PROCESS_QUERY_ARGS = ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command'] as const;

export function inspectWindowsProcessCommand(pid: number):
  | { ok: true; command: string }
  | { ok: false; reason: 'not_found' | 'inspect_failed' } {
  if (!Number.isInteger(pid) || pid <= 1) return { ok: false, reason: 'not_found' };

  const result = spawnSync('powershell.exe', [
    ...WINDOWS_PROCESS_QUERY_ARGS,
    "$ErrorActionPreference='Stop'; [Console]::OutputEncoding=[Text.Encoding]::UTF8; " +
      `$p=Get-CimInstance Win32_Process -Filter 'ProcessId = ${pid}'; ` +
      "if ($null -eq $p) { 'null' } elseif (!$p.CommandLine) { 'false' } else { ConvertTo-Json -Compress -InputObject $p.CommandLine }",
  ], { encoding: 'utf8', windowsHide: true });

  if (result.status !== 0) return { ok: false, reason: 'inspect_failed' };
  try {
    const command: unknown = JSON.parse(result.stdout.replace(/^\uFEFF/u, '').trim());
    if (command === null) return { ok: false, reason: 'not_found' };
    if (typeof command === 'string' && command.trim()) return { ok: true, command };
  } catch {
    // Without a verified command the caller must refuse to stop the process.
  }
  return { ok: false, reason: 'inspect_failed' };
}

function listUnixProcesses(spawnProcessList: SpawnProcessList = spawnSync): ProcessEntry[] {
  const result = spawnProcessList('ps', ['-axo', 'pid=,ppid=,pgid='], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  });

  if (result.status !== 0 || typeof result.stdout !== 'string' || result.stdout.length === 0) {
    return [];
  }

  const entries: ProcessEntry[] = [];
  for (const line of result.stdout.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    const [pidText, ppidText, pgidText] = trimmed.split(/\s+/, 3);
    const pid = Number.parseInt(pidText ?? '', 10);
    const ppid = Number.parseInt(ppidText ?? '', 10);
    const pgid = Number.parseInt(pgidText ?? '', 10);
    if (!Number.isInteger(pid) || !Number.isInteger(ppid) || !Number.isInteger(pgid) || pid <= 0 || pgid <= 0) continue;
    entries.push({ pid, ppid, pgid });
  }

  return entries;
}

function listWindowsProcesses(spawnProcessList: SpawnProcessList = spawnSync): ProcessEntry[] {
  const result = spawnProcessList(
    'powershell.exe',
    [
      ...WINDOWS_PROCESS_QUERY_ARGS,
      "$ErrorActionPreference='Stop'; $p=@(Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId); ConvertTo-Json -Compress -InputObject $p",
    ],
    {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    },
  );

  if (result.status !== 0 || typeof result.stdout !== 'string' || result.stdout.length === 0) {
    throw new Error('Unable to inspect the Windows process tree with PowerShell Get-CimInstance');
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(result.stdout.replace(/^\uFEFF/u, '').trim()) as unknown;
  } catch (error) {
    throw new Error(
      `Unable to parse the Windows process tree: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const rows = Array.isArray(parsed) ? parsed : [parsed];
  const entries: ProcessEntry[] = [];
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const record = row as { ProcessId?: unknown; ParentProcessId?: unknown };
    const pid = Number(record.ProcessId);
    const ppid = Number(record.ParentProcessId);
    if (!Number.isInteger(pid) || !Number.isInteger(ppid) || pid <= 0 || ppid < 0) continue;
    entries.push({ pid, ppid, pgid: pid });
  }
  return entries;
}

export function collectDescendantPids(
  rootPid: number,
  options: Readonly<{
    platform?: NodeJS.Platform;
    spawnProcessList?: SpawnProcessList;
  }> = {},
): number[] {
  if (!Number.isInteger(rootPid) || rootPid <= 0) return [];

  const platform = options.platform ?? process.platform;
  const snapshot = platform === 'win32'
    ? listWindowsProcesses(options.spawnProcessList)
    : listUnixProcesses(options.spawnProcessList);

  const childrenByParent = new Map<number, number[]>();
  for (const entry of snapshot) {
    if (entry.ppid <= 0) continue;
    const children = childrenByParent.get(entry.ppid);
    if (children) {
      children.push(entry.pid);
    } else {
      childrenByParent.set(entry.ppid, [entry.pid]);
    }
  }

  const descendants = new Set<number>();
  const queue = [...(childrenByParent.get(rootPid) ?? [])];
  while (queue.length > 0) {
    const pid = queue.shift();
    if (typeof pid !== 'number' || pid <= 0 || descendants.has(pid)) continue;
    descendants.add(pid);
    const children = childrenByParent.get(pid);
    if (children) queue.push(...children);
  }

  return [...descendants];
}

function signalProcessGroup(groupId: number, signal: NodeJS.Signals): boolean {
  try {
    process.kill(-groupId, signal);
    return true;
  } catch {
    return false;
  }
}

type UnixProcessTreeTargets = Readonly<{
  groupByPid: ReadonlyMap<number, number | undefined>;
  groupIds: readonly number[];
}>;

function collectTreeTargets(rootPid: number, additionalPids: number[]): UnixProcessTreeTargets {
  const snapshot = listUnixProcesses();
  const byPid = new Map(snapshot.map((entry) => [entry.pid, entry] as const));
  const childrenByParent = new Map<number, number[]>();

  for (const entry of snapshot) {
    if (entry.ppid <= 0) continue;
    const children = childrenByParent.get(entry.ppid);
    if (children) {
      children.push(entry.pid);
    } else {
      childrenByParent.set(entry.ppid, [entry.pid]);
    }
  }

  const roots = new Set<number>();
  if (Number.isInteger(rootPid) && rootPid > 0) roots.add(rootPid);
  for (const pid of additionalPids) {
    if (Number.isInteger(pid) && pid > 0) roots.add(pid);
  }

  const pids = new Set<number>();
  const queue = [...roots];
  while (queue.length > 0) {
    const pid = queue.shift();
    if (typeof pid !== 'number' || pid <= 0 || pids.has(pid)) continue;
    pids.add(pid);
    const children = childrenByParent.get(pid);
    if (children) queue.push(...children);
  }

  const groupIds = new Set<number>();
  for (const rootPid of roots) {
    if (!Number.isInteger(rootPid) || rootPid <= 0) continue;
    const entry = byPid.get(rootPid);
    if (entry?.pgid && entry.pgid > 0 && entry.pgid === rootPid) {
      groupIds.add(entry.pgid);
      continue;
    }
    // Detached wrappers use the child pid as the process-group id on Unix. Preserve
    // that fallback even after the root process exits so orphaned descendants can be reaped.
    groupIds.add(rootPid);
  }
  for (const pid of pids) {
    const entry = byPid.get(pid);
    if (entry && entry.pgid > 0 && entry.pgid === pid) {
      groupIds.add(entry.pgid);
    }
  }

  for (const entry of snapshot) {
    if (groupIds.has(entry.pgid)) {
      pids.add(entry.pid);
    }
  }

  return {
    groupByPid: new Map([...pids].map(pid => [pid, byPid.get(pid)?.pgid])),
    groupIds: [...groupIds],
  };
}

function signalTargets(targets: UnixProcessTreeTargets, signal: NodeJS.Signals): void {
  const signaledGroups = new Set(targets.groupIds.filter(groupId => signalProcessGroup(groupId, signal)));
  const orderedPids = [...targets.groupByPid.keys()].sort((left, right) => right - left);
  for (const pid of orderedPids) {
    const groupId = targets.groupByPid.get(pid);
    if (groupId === undefined || !signaledGroups.has(groupId)) {
      tryKillPid(pid, signal);
    }
  }
}

function allTargetsStopped(targets: UnixProcessTreeTargets): boolean {
  return [...targets.groupByPid.keys()].every(pid => !isProcessAlive(pid));
}

export async function terminateProcessTreeByPid(
  pid: number,
  options: { graceMs?: number; pollMs?: number; skipAliveCheck?: boolean; additionalPids?: number[] } = {},
): Promise<void> {
  if (!Number.isInteger(pid) || pid <= 0) return;

  const graceMsRaw = options.graceMs;
  const pollMsRaw = options.pollMs;
  const skipAliveCheck = options.skipAliveCheck === true;
  const additionalPids = Array.isArray(options.additionalPids) ? options.additionalPids : [];
  const graceMs = typeof graceMsRaw === 'number' && Number.isInteger(graceMsRaw) && graceMsRaw >= 0 ? graceMsRaw : 10_000;
  const pollMs = typeof pollMsRaw === 'number' && Number.isInteger(pollMsRaw) && pollMsRaw > 0 ? pollMsRaw : 100;

  if (!skipAliveCheck && !isProcessAlive(pid) && additionalPids.every((extraPid) => !isProcessAlive(extraPid))) return;

  if (process.platform === 'win32') {
    const rootStopped = taskkillTree(pid);
    for (const extraPid of additionalPids) {
      const descendantStopped = taskkillTree(extraPid);
      if (!descendantStopped && isProcessAlive(extraPid)) {
        throw new Error(`Failed to terminate Windows descendant process ${extraPid}`);
      }
    }
    if (!rootStopped && isProcessAlive(pid)) {
      throw new Error(`Failed to terminate Windows process tree ${pid}`);
    }
    return;
  }

  signalTargets(collectTreeTargets(pid, additionalPids), 'SIGTERM');

  const startedAt = Date.now();
  while (Date.now() - startedAt < graceMs) {
    const targets = collectTreeTargets(pid, additionalPids);
    if (allTargetsStopped(targets)) return;
    await sleep(pollMs);
  }

  signalTargets(collectTreeTargets(pid, additionalPids), 'SIGKILL');

  const killDeadline = Date.now() + Math.max(250, pollMs * 4);
  while (Date.now() < killDeadline) {
    const targets = collectTreeTargets(pid, additionalPids);
    if (allTargetsStopped(targets)) return;
    await sleep(pollMs);
  }
}
