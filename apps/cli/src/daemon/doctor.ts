/**
 * Daemon doctor utilities
 * 
 * Process discovery and cleanup functions for the daemon
 * Helps diagnose and fix issues with hung or orphaned processes
 */

import spawn from 'cross-spawn';
import path from 'node:path';
import { execFile, execFileSync } from 'node:child_process';
import { readFile, readlink } from 'node:fs/promises';
import { PUBLIC_RELEASE_RING_IDS, resolveFirstPartyComponentPublicReleaseVariant } from '@happier-dev/cli-common/firstPartyRuntime';
import { listProcessSnapshot } from './processSnapshotCache';
import { posixPsEnvironment } from './posixPs';
import { logger } from '@/ui/logger';

const SAFE_RESPAWN_ENVIRONMENT_VARIABLE_KEYS = ['CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'CODEX_SQLITE_HOME'] as const;
const DAEMON_OWNERSHIP_ENVIRONMENT_VARIABLE_KEYS = [
  'HAPPIER_HOME_DIR',
  'HAPPIER_ACTIVE_SERVER_ID',
  'HAPPIER_DAEMON_LIFECYCLE_SCOPE_ID',
  'HAPPIER_SERVER_URL',
  'HAPPIER_WEBAPP_URL',
  'HAPPIER_PUBLIC_SERVER_URL',
] as const;
const HAPPY_CLI_PROCESS_NAMES = new Set(PUBLIC_RELEASE_RING_IDS.flatMap((channel) =>
  resolveFirstPartyComponentPublicReleaseVariant({ componentId: 'happier-cli', channel }).installShims
    .flatMap((name) => [name, `${name}.exe`]),
));
const WINDOWS_HAPPY_HOST_PROCESS_NAMES = new Set([...HAPPY_CLI_PROCESS_NAMES, 'node', 'node.exe', 'bun', 'bun.exe', 'mainthread']);

export type DaemonOwnershipEnvironmentVariables = Partial<Record<
  typeof DAEMON_OWNERSHIP_ENVIRONMENT_VARIABLE_KEYS[number],
  string
>>;

export type HappyProcessInfo = {
  pid: number;
  command: string;
  type: string;
  cwd?: string;
  environmentVariables?: Record<string, string>;
  daemonOwnershipEnvironmentVariables?: DaemonOwnershipEnvironmentVariables;
};

export type ProcessInfoByPid = {
  pid: number;
  ppid?: number;
  stat?: string;
  name?: string;
  cmd?: string;
  cwd?: string;
  environmentVariables?: Record<string, string>;
  daemonOwnershipEnvironmentVariables?: DaemonOwnershipEnvironmentVariables;
};

type RawProcessInfo = ProcessInfoByPid & {
  windowsCreationDateUtc?: string;
};

function parseEnvironmentEntries(entries: readonly string[]): Array<readonly [string, string]> {
  return entries.flatMap((entry) => {
    const index = entry.indexOf('=');
    if (index <= 0) return [];
    return [[entry.slice(0, index), entry.slice(index + 1)] as const];
  });
}

function pickEnvironmentVariables<Key extends string>(
  pairs: readonly (readonly [string, string])[],
  keys: readonly Key[],
): Partial<Record<Key, string>> | undefined {
  const keySet = new Set<string>(keys);
  const picked: Partial<Record<Key, string>> = {};
  for (const [key, value] of pairs) {
    if (!keySet.has(key)) continue;
    const trimmed = value.trim();
    if (trimmed) {
      picked[key as Key] = trimmed;
    }
  }
  return Object.keys(picked).length > 0 ? picked : undefined;
}

async function readProcessEnvironmentPairsFromProcfs(pid: number): Promise<Array<readonly [string, string]> | null> {
  if (process.platform !== 'linux') return null;
  try {
    const raw = await readFile(`/proc/${pid}/environ`);
    if (!raw || raw.length === 0) return null;
    return parseEnvironmentEntries(raw.toString('utf8').split('\u0000').filter(Boolean));
  } catch {
    return null;
  }
}

async function readSafeRespawnEnvironmentVariablesFromProcfs(pid: number): Promise<Record<string, string> | undefined> {
  const pairs = await readProcessEnvironmentPairsFromProcfs(pid);
  return pairs
    ? pickEnvironmentVariables(pairs, SAFE_RESPAWN_ENVIRONMENT_VARIABLE_KEYS)
    : undefined;
}

async function readDaemonOwnershipEnvironmentVariablesFromProcfs(
  pid: number,
): Promise<DaemonOwnershipEnvironmentVariables | undefined> {
  const pairs = await readProcessEnvironmentPairsFromProcfs(pid);
  return pairs
    ? pickEnvironmentVariables(pairs, DAEMON_OWNERSHIP_ENVIRONMENT_VARIABLE_KEYS)
    : undefined;
}

function readDaemonOwnershipEnvironmentVariablesFromPosixPs(
  pid: number,
): DaemonOwnershipEnvironmentVariables | undefined {
  if (process.platform === 'linux' || process.platform === 'win32') return undefined;
  try {
    const raw = execFileSync('ps', ['eww', '-p', String(pid), '-o', 'command='], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      env: posixPsEnvironment(),
    });
    const pairs = parseEnvironmentEntries(raw.split(/\s+/u).filter(Boolean));
    return pickEnvironmentVariables(pairs, DAEMON_OWNERSHIP_ENVIRONMENT_VARIABLE_KEYS);
  } catch {
    return undefined;
  }
}

async function readDaemonOwnershipEnvironmentVariablesByPid(
  pid: number,
): Promise<DaemonOwnershipEnvironmentVariables | undefined> {
  return await readDaemonOwnershipEnvironmentVariablesFromProcfs(pid)
    ?? readDaemonOwnershipEnvironmentVariablesFromPosixPs(pid);
}

async function getProcessInfoByPidProcfs(
  pid: number,
): Promise<RawProcessInfo | null> {
  // Prefer /proc on Linux: it's faster and avoids races/parsing issues from repeated `ps` calls.
  if (process.platform !== 'linux') return null;
  try {
    const raw = await readFile(`/proc/${pid}/cmdline`);
    if (!raw || raw.length === 0) return null;
    const parts = raw
      .toString('utf8')
      .split('\u0000')
      .filter(Boolean);
    if (parts.length === 0) return null;
    const cmd = parts.join(' ');
    const name = path.basename(parts[0] ?? '');
    const cwd = await readlink(`/proc/${pid}/cwd`).catch(() => undefined);
    const environmentPairs = await readProcessEnvironmentPairsFromProcfs(pid);
    const environmentVariables = environmentPairs
      ? pickEnvironmentVariables(environmentPairs, SAFE_RESPAWN_ENVIRONMENT_VARIABLE_KEYS)
      : undefined;
    const daemonOwnershipEnvironmentVariables = environmentPairs
      ? pickEnvironmentVariables(environmentPairs, DAEMON_OWNERSHIP_ENVIRONMENT_VARIABLE_KEYS)
      : undefined;
    return { pid, name, cmd, cwd, environmentVariables, daemonOwnershipEnvironmentVariables };
  } catch {
    return null;
  }
}

function normalizeProcessName(name: string | undefined): string {
  const normalized = String(name ?? '').trim().replaceAll('\\', '/').toLowerCase();
  return normalized.split('/').pop() ?? normalized;
}

function isWindowsHappyHostProcessCandidate(name: string | undefined): boolean {
  return WINDOWS_HAPPY_HOST_PROCESS_NAMES.has(normalizeProcessName(name));
}

function parsePositiveInt(value: unknown): number | null {
  const parsed = typeof value === 'number'
    ? value
    : Number.parseInt(typeof value === 'string' ? value : '', 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function parseWindowsProcessInfoOutput(output: string): Map<number, RawProcessInfo> {
  const trimmed = output.trim();
  if (!trimmed) return new Map();

  const parsed = JSON.parse(trimmed) as unknown;
  const rows = Array.isArray(parsed) ? parsed : [parsed];
  const result = new Map<number, RawProcessInfo>();
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const pid = parsePositiveInt((row as { ProcessId?: unknown }).ProcessId);
    if (!pid) continue;
    const parent = (row as { ParentProcessId?: unknown }).ParentProcessId;
    const ppid = typeof parent === 'number' && Number.isSafeInteger(parent) && parent >= 0 ? parent : undefined;
    const name = typeof (row as { Name?: unknown }).Name === 'string' ? (row as { Name?: string }).Name : undefined;
    const commandLine = typeof (row as { CommandLine?: unknown }).CommandLine === 'string'
      ? (row as { CommandLine?: string }).CommandLine?.trim()
      : undefined;
    const creationDate = (row as { CreationDateUtc?: unknown }).CreationDateUtc;
    // The fixed-width UTC format sorts chronologically at full CIM precision.
    const windowsCreationDateUtc = typeof creationDate === 'string'
      && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{7}Z$/.test(creationDate)
      && Number.isFinite(Date.parse(creationDate))
      ? creationDate
      : undefined;
    result.set(pid, {
      pid,
      ppid,
      ...(name ? { name } : {}),
      ...(commandLine ? { cmd: commandLine } : {}),
      ...(windowsCreationDateUtc ? { windowsCreationDateUtc } : {}),
    });
  }
  return result;
}

// CIM may take several seconds on Windows. Await completion without blocking the daemon's
// event loop or imposing a query-local deadline on otherwise valid process evidence.
async function runWindowsProcessQuery(
  script: string,
): Promise<Map<number, RawProcessInfo>> {
  try {
    const output = await new Promise<string>((resolve, reject) => {
      execFile(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', script],
        { encoding: 'utf8', windowsHide: true },
        (error, stdout) => {
          if (error) reject(error);
          else resolve(stdout);
        },
      );
    });
    return parseWindowsProcessInfoOutput(output);
  } catch {
    // Keep best-effort inspection observable without logging command lines or query output.
    logger.warnFile('[DAEMON] Windows process query failed; process information is unavailable');
    return new Map();
  }
}

async function getProcessInfosByPidWindows(
  pids: readonly number[],
): Promise<Map<number, RawProcessInfo>> {
  if (process.platform !== 'win32') return new Map();

  const uniquePids = Array.from(new Set(pids.filter((pid) => Number.isInteger(pid) && pid > 0)));
  if (uniquePids.length === 0) return new Map();

  const filter = uniquePids.map((pid) => `ProcessId=${pid}`).join(' OR ');
  const script = [
    `$rows = Get-CimInstance Win32_Process -Filter "${filter}" | Select-Object ProcessId, ParentProcessId, Name, CommandLine`,
    'if ($null -eq $rows) { return }',
    '$rows | ConvertTo-Json -Compress',
  ].join('; ');
  return await runWindowsProcessQuery(script);
}

async function getAllProcessInfosWindows(): Promise<Map<number, RawProcessInfo>> {
  if (process.platform !== 'win32') return new Map();

  const script = [
    '$rows = Get-CimInstance Win32_Process -ErrorAction Stop | Select-Object ProcessId, ParentProcessId, Name, CommandLine, @{Name="CreationDateUtc"; Expression={ if ($null -ne $_.CreationDate) { $_.CreationDate.ToUniversalTime().ToString("O") } }}',
    'if ($null -eq $rows) { return }',
    '$rows | ConvertTo-Json -Compress',
  ].join('; ');
  return await runWindowsProcessQuery(script);
}

/** Read the live ancestor chain through the same Windows inventory used by daemon inspection. */
export async function findWindowsHappyProcessAncestors(): Promise<HappyProcessInfo[]> {
  if (process.platform !== 'win32') return [];
  const processes = await getAllProcessInfosWindows();
  if (processes.size === 0) throw new Error('Windows process inventory is unavailable');
  const ancestors: HappyProcessInfo[] = [];
  const visited = new Set<number>([process.pid]);
  let childCreationDate = processes.get(process.pid)?.windowsCreationDateUtc;
  let pid = process.ppid;
  while (pid > 0) {
    const proc = processes.get(pid);
    // A newer occupant of that PID is unrelated. Check this before classification
    // or cycle detection so stale parent links cannot implicate a live process.
    if (childCreationDate && proc?.windowsCreationDateUtc && proc.windowsCreationDateUtc > childCreationDate) break;
    if (visited.has(pid)) throw new Error('Windows process ancestry contains a cycle');
    // A parent may already have exited; Windows retains its PID on surviving children.
    if (!proc) break;
    visited.add(pid);
    // Windows can omit command lines for system/service ancestors. Only a potential
    // Happier host needs one for classification; still walk through every parent.
    if (proc.ppid === undefined || !proc.name || (!proc.cmd && isWindowsHappyHostProcessCandidate(proc.name))) {
      throw new Error(`Cannot inspect Windows ancestor PID ${pid}`);
    }
    const classified = classifyHappyProcess(proc);
    if (classified) ancestors.push(classified);
    childCreationDate = proc.windowsCreationDateUtc;
    pid = proc.ppid;
  }
  return ancestors;
}

async function getProcessInfoByPidWindows(pid: number): Promise<{ pid: number; name?: string; cmd?: string } | null> {
  return (await getProcessInfosByPidWindows([pid])).get(pid) ?? null;
}

function getProcessInfoByPidPosix(pid: number): RawProcessInfo | null {
  if (process.platform === 'linux' || process.platform === 'win32') return null;

  try {
    const output = execFileSync('ps', ['-o', 'stat=,ucomm=,command=', '-p', String(pid)], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      env: posixPsEnvironment(),
    }).trim();
    const line = output
      .split('\n')
      .map((entry) => entry.trim())
      .find((entry) => entry.length > 0);
    if (!line) return null;

    const match = /^(\S+)\s+(\S+)\s+(.*)$/.exec(line) ?? /^(\S+)\s+(\S+)$/.exec(line);
    if (!match) return null;

    const stat = match[1]?.trim() ?? '';
    const name = match[2]?.trim() ?? '';
    const cmd = match[3]?.trim() || name;

    if (!stat || (!name && !cmd)) return null;
    const daemonOwnershipEnvironmentVariables = readDaemonOwnershipEnvironmentVariablesFromPosixPs(pid);
    return {
      pid,
      stat,
      ...(name ? { name } : {}),
      ...(cmd ? { cmd } : {}),
      ...(daemonOwnershipEnvironmentVariables
        ? { daemonOwnershipEnvironmentVariables }
        : {}),
    };
  } catch {
    return null;
  }
}

/**
 * Canonical cross-platform PID inspection for callers that need the live executable/command line.
 * Platform-specific retrieval stays here so lifecycle and provider code do not grow competing
 * `ps`/procfs/CIM readers with divergent failure behavior.
 */
export async function readProcessInfoByPid(pid: number): Promise<ProcessInfoByPid | null> {
  if (!Number.isInteger(pid) || pid <= 0) return null;
  return await getProcessInfoByPidProcfs(pid)
    ?? getProcessInfoByPidPosix(pid)
    ?? await getProcessInfoByPidWindows(pid);
}

/**
 * Find all Happier CLI processes (including current process)
 */
export function classifyHappyProcess(proc: RawProcessInfo): HappyProcessInfo | null {
  const cmd = proc.cmd || '';
  const name = proc.name || '';
  const normalizedCommand = cmd.replaceAll('\\', '/');
  const normalizedName = normalizeProcessName(name);
  const isNodeHostProcess = normalizedName === 'node' || normalizedName === 'node.exe' || normalizedName === 'mainthread';
  const isCliSourceSnapshotCommand =
    normalizedCommand.includes('/cli-dist-snapshot/src/index.ts') ||
    normalizedCommand.includes('/cli-dist/src/index.ts') ||
    (
      (normalizedCommand.includes('/.project/logs/e2e/') || normalizedCommand.includes('/.project/tmp/')) &&
      /\/cli-[^/\s]+\/src\/index\.ts(?:\s|$)/.test(normalizedCommand)
    );
  const isRunnerSnapshotCommand =
    /\/\.runner-snapshots\/[^/\s]+\/index\.mjs(?:\s|$)/.test(normalizedCommand) ||
    /\/dist\/\.runner-snapshots\/[^/\s]+\/index\.mjs(?:\s|$)/.test(normalizedCommand);

  // NOTE: Be intentionally strict here. This classification is used for PID reuse safety
  // (reattach + stopSession). A false positive could cause us to adopt/kill a non-Happy process.
  const isHappy =
    (isNodeHostProcess &&
      (normalizedCommand.includes('@happier-dev/cli') ||
        normalizedCommand.includes('dist/index.mjs') ||
        normalizedCommand.includes('package-dist/index.mjs') ||
        normalizedCommand.includes('bin/happier.mjs') ||
        isRunnerSnapshotCommand ||
        // Some runtime handoff paths execute snapshot `src/index.ts` directly under `node`
        // (without the tsx import hook), so keep this as a first-class Happy process shape.
        isCliSourceSnapshotCommand ||
        (normalizedCommand.includes('tsx') &&
          normalizedCommand.includes('src/index.ts') &&
          (normalizedCommand.includes('apps/cli') ||
            normalizedCommand.includes('@happier-dev/cli') ||
            isCliSourceSnapshotCommand)))) ||
    normalizedCommand.includes('happier.mjs') ||
    normalizedCommand.includes('@happier-dev/cli') ||
    normalizedCommand.includes('package-dist/index.mjs') ||
    HAPPY_CLI_PROCESS_NAMES.has(normalizedName);

  if (!isHappy) return null;

  // Classify process type
  let type = 'unknown';
  if (proc.pid === process.pid) {
    type = 'current';
  } else if (cmd.includes('--version')) {
    type = cmd.includes('tsx') ? 'dev-daemon-version-check' : 'daemon-version-check';
  } else if (cmd.includes('daemon start-sync') || cmd.includes('daemon start')) {
    type = cmd.includes('tsx') ? 'dev-daemon' : 'daemon';
  } else if (indicatesDaemonStartedSessionCommand(cmd)) {
    type = cmd.includes('tsx') ? 'dev-daemon-spawned' : 'daemon-spawned-session';
  } else if (cmd.includes('doctor')) {
    type = cmd.includes('tsx') ? 'dev-doctor' : 'doctor';
  } else {
    type = cmd.includes('tsx') ? 'dev-session' : 'user-session';
  }

  return {
    pid: proc.pid,
    command: cmd || name,
    type,
    ...(proc.daemonOwnershipEnvironmentVariables
      ? { daemonOwnershipEnvironmentVariables: proc.daemonOwnershipEnvironmentVariables }
      : {}),
  };
}

export function indicatesDaemonStartedSessionCommand(command: string): boolean {
  const normalized = command.replace(/\s+/g, ' ').trim();
  return /(?:^|[\s"])--started-by"?(?:=|\s+)\s*"?daemon"?(?=$|[\s"])/i.test(normalized);
}

async function findAllHappyProcessesSnapshot(): Promise<HappyProcessInfo[]> {
  try {
    const processes = await listProcessSnapshot().catch((error: unknown) => {
      if (process.platform !== 'win32') throw error;
      return [];
    });
    const windowsProcessInfoByPid = await getProcessInfosByPidWindows(
      processes.filter((proc) => isWindowsHappyHostProcessCandidate(proc.name)).map((proc) => proc.pid),
    );
    const allProcesses: HappyProcessInfo[] = [];
    
    for (const proc of processes) {
      const procfsInfo = process.platform === 'linux' ? await getProcessInfoByPidProcfs(proc.pid) : null;
      const classified = classifyHappyProcess(procfsInfo ?? windowsProcessInfoByPid.get(proc.pid) ?? proc);
      if (!classified) continue;
      if (procfsInfo?.cwd) classified.cwd = procfsInfo.cwd;
      if (procfsInfo?.environmentVariables) classified.environmentVariables = procfsInfo.environmentVariables;
      if (!classified.daemonOwnershipEnvironmentVariables) {
        const daemonOwnershipEnvironmentVariables = await readDaemonOwnershipEnvironmentVariablesByPid(classified.pid);
        if (daemonOwnershipEnvironmentVariables) {
          classified.daemonOwnershipEnvironmentVariables = daemonOwnershipEnvironmentVariables;
        }
      }
      allProcesses.push(classified);
    }

    if (process.platform === 'win32' && allProcesses.length === 0) {
      for (const proc of (await getAllProcessInfosWindows()).values()) {
        const classified = classifyHappyProcess(proc);
        if (!classified) continue;
        allProcesses.push(classified);
      }
    }

    return allProcesses;
  } catch (error) {
    return [];
  }
}

let findAllHappyProcessesInFlight: Promise<HappyProcessInfo[]> | null = null;

export async function findAllHappyProcesses(): Promise<HappyProcessInfo[]> {
  if (findAllHappyProcessesInFlight) {
    return await findAllHappyProcessesInFlight;
  }
  const snapshot = findAllHappyProcessesSnapshot();
  findAllHappyProcessesInFlight = snapshot;
  try {
    return await snapshot;
  } finally {
    if (findAllHappyProcessesInFlight === snapshot) {
      findAllHappyProcessesInFlight = null;
    }
  }
}

export async function findHappyProcessByPid(pid: number): Promise<HappyProcessInfo | null> {
  const classified = await classifyProcessByPid(pid);
  if (classified.kind === 'happy') return classified.process;
  return null;
}

export type ProcessByPidClassification =
  | Readonly<{ kind: 'happy'; process: HappyProcessInfo }>
  | Readonly<{ kind: 'not_happy' }>
  | Readonly<{ kind: 'unknown' }>;

export type DaemonLifecycleProcessByPidClassification =
  | Readonly<{ kind: 'daemon'; process: HappyProcessInfo }>
  | Readonly<{ kind: 'not_daemon' }>
  | Readonly<{ kind: 'unknown' }>;

function classifyRawProcessByPid(proc: RawProcessInfo): ProcessByPidClassification {
  const happy = classifyHappyProcess(proc);
  return happy ? { kind: 'happy', process: happy } : { kind: 'not_happy' };
}

export async function classifyProcessByPid(pid: number): Promise<ProcessByPidClassification> {
  const processInfo = await readProcessInfoByPid(pid);
  if (processInfo) {
    return classifyRawProcessByPid(processInfo);
  }
  const all = await findAllHappyProcesses();
  const happy = all.find((p) => p.pid === pid);
  return happy ? { kind: 'happy', process: happy } : { kind: 'unknown' };
}

/**
 * Classify whether a PID can own the daemon lifecycle without collapsing a verified unrelated
 * process into the same result as an unreadable process. Lifecycle callers may reclaim the former
 * but must keep the latter fail-closed unless an authenticated control probe proves ownership.
 */
export async function classifyDaemonLifecycleProcessByPid(
  pid: number,
): Promise<DaemonLifecycleProcessByPidClassification> {
  const classified = await classifyProcessByPid(pid);
  if (classified.kind === 'unknown') return classified;
  if (classified.kind === 'not_happy') return { kind: 'not_daemon' };
  return classified.process.type === 'daemon' || classified.process.type === 'dev-daemon'
    ? { kind: 'daemon', process: classified.process }
    : { kind: 'not_daemon' };
}

/**
 * Find all runaway Happier CLI processes that should be killed
 */
export async function findRunawayHappyProcesses(): Promise<Array<{ pid: number, command: string }>> {
  const allProcesses = await findAllHappyProcesses();
  
  // Filter to just runaway processes (excluding current process)
  return allProcesses
    .filter(p => 
      p.pid !== process.pid && (
        p.type === 'daemon' ||
        p.type === 'dev-daemon' ||
        p.type === 'daemon-spawned-session' ||
        p.type === 'dev-daemon-spawned' ||
        p.type === 'daemon-version-check' ||
        p.type === 'dev-daemon-version-check'
      )
    )
    .map(p => ({ pid: p.pid, command: p.command }));
}

/**
 * Kill all runaway Happier CLI processes
 */
export async function killRunawayHappyProcesses(): Promise<{ killed: number, errors: Array<{ pid: number, error: string }> }> {
  const runawayProcesses = await findRunawayHappyProcesses();
  const errors: Array<{ pid: number, error: string }> = [];
  let killed = 0;
  
  for (const { pid, command } of runawayProcesses) {
    try {
      console.log(`Killing runaway process PID ${pid}: ${command}`);
      
      if (process.platform === 'win32') {
        // Windows: use taskkill
        const result = spawn.sync('taskkill', ['/F', '/PID', pid.toString()], { stdio: 'pipe' });
        if (result.error) throw result.error;
        if (result.status !== 0) throw new Error(`taskkill exited with code ${result.status}`);
      } else {
        // Unix: try SIGTERM first
        process.kill(pid, 'SIGTERM');
        
        // Wait a moment
        await new Promise(resolve => setTimeout(resolve, 1000));
        
        // Check if still alive
        const processes = await listProcessSnapshot({ ttlMs: 0 });
        const stillAlive = processes.find(p => p.pid === pid);
        if (stillAlive) {
          console.log(`Process PID ${pid} ignored SIGTERM, using SIGKILL`);
          process.kill(pid, 'SIGKILL');
        }
      }
      
      console.log(`Successfully killed runaway process PID ${pid}`);
      killed++;
    } catch (error) {
      const errorMessage = (error as Error).message;
      errors.push({ pid, error: errorMessage });
      console.log(`Failed to kill process PID ${pid}: ${errorMessage}`);
    }
  }

  return { killed, errors };
}
