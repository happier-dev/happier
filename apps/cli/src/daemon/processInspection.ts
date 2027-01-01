import { ancestorsOf, indexCensus, readProcessCensus, type DaemonOwnershipEnvironment, type ProcessCensusRow } from '@/processes/census/processCensus';
import { censusRowToProcessFact } from '@/processes/census/processFacts';
import { compareProcessPrincipals } from '@/processes/ownership/principal';
import { isJavaScriptRuntimeExecutable } from '@/daemon/service/runtimeTarget';

import { PUBLIC_RELEASE_RING_IDS } from '@happier-dev/release-runtime/releaseRings';
import { resolveFirstPartyComponentPublicReleaseVariant } from '@happier-dev/cli-common/firstPartyRuntime/componentCatalog';

const HAPPY_CLI_PROCESS_NAMES = new Set(PUBLIC_RELEASE_RING_IDS.flatMap((channel) =>
  resolveFirstPartyComponentPublicReleaseVariant({ componentId: 'happier-cli', channel }).installShims
    .flatMap((name) => [name, `${name}.exe`]),
));

export type DaemonOwnershipEnvironmentVariables = DaemonOwnershipEnvironment;

export type HappyProcessInfo = {
  pid: number;
  command: string;
  argv?: readonly string[];
  type: string;
  daemonOwnershipEnvironmentVariables?: DaemonOwnershipEnvironmentVariables;
};

type RawProcessInfo = {
  pid: number;
  name?: string;
  cmd?: string;
  executablePath?: string;
  daemonOwnershipEnvironmentVariables?: DaemonOwnershipEnvironmentVariables;
};

function projectDoctorProcessInfo(row: ProcessCensusRow): RawProcessInfo {
  const fact = censusRowToProcessFact(row);
  return {
    pid: row.pid,
    name: fact.name,
    cmd: fact.command,
    executablePath: fact.executablePath,
    ...(row.ownershipEnvironment ? { daemonOwnershipEnvironmentVariables: row.ownershipEnvironment } : {}),
  };
}

function normalizeProcessName(name: string | undefined): string {
  const normalized = String(name ?? '').trim().replaceAll('\\', '/').toLowerCase();
  return normalized.split('/').pop() ?? normalized;
}

function isJavaScriptHostProcessName(name: string): boolean {
  return isJavaScriptRuntimeExecutable(name) || name === 'mainthread' || name === 'node-mainthread';
}

function isCliSourceSnapshotCommand(normalizedCommand: string): boolean {
  return /\/(?:cli-dist-snapshot|cli-dist|cli-source-snapshot-source-\d+-\d+-\d+)\/src\/index\.ts(?=["']?(?:\s|$))/u
    .test(normalizedCommand);
}

/**
 * Identify CLI roots for lifecycle safety and reattachment. This is not the
 * ownership classifier or the public process listing.
 */
export function classifyHappyProcess(proc: RawProcessInfo): HappyProcessInfo | null {
  const cmd = proc.cmd || '';
  const name = proc.name || '';
  const normalizedCommand = cmd.replaceAll('\\', '/');
  const normalizedName = normalizeProcessName(name);
  // Any JavaScript runtime that hosts the CLI bundle (Node, Bun, the packaged runtime): the one list
  // the daemon's runtime target owns. A census may report Node's main thread name instead.
  const isNodeHostProcess = isJavaScriptHostProcessName(normalizedName);
  // An installed SEA has no script path in argv, and the OS can report its Node thread name.
  const isInstalledCliExecutable = isNodeHostProcess && HAPPY_CLI_PROCESS_NAMES.has(normalizeProcessName(proc.executablePath));
  const isCliSourceSnapshot = isCliSourceSnapshotCommand(normalizedCommand);
  // The canonical source registration imports tsx internally, so its name need
  // not appear in argv. Recognize the CLI entrypoint for both source and builds.
  const isWorkspaceCli = /\/apps\/cli\/src\/index\.(?:mjs|ts)(?=["']?(?:\s|$))/u.test(normalizedCommand);

  // NOTE: Be intentionally strict here. This classification is used for PID reuse safety
  // (reattach + stopSession). A false positive could cause us to adopt/kill a non-Happy process.
  const isHappy =
    (isNodeHostProcess &&
      (normalizedCommand.includes('@happier-dev/cli') ||
        normalizedCommand.includes('dist/index.mjs') ||
        normalizedCommand.includes('package-dist/index.mjs') ||
        normalizedCommand.includes('bin/happier.mjs') ||
        isWorkspaceCli ||
        // Some runtime handoff paths execute snapshot `src/index.ts` directly under `node`
        // (without the tsx import hook), so keep this as a first-class Happy process shape.
        isCliSourceSnapshot ||
        (normalizedCommand.includes('tsx') &&
          normalizedCommand.includes('src/index.ts') &&
          (normalizedCommand.includes('apps/cli') ||
            normalizedCommand.includes('@happier-dev/cli') ||
            isCliSourceSnapshot)))) ||
    normalizedCommand.includes('happier.mjs') ||
    normalizedCommand.includes('@happier-dev/cli') ||
    normalizedCommand.includes('package-dist/index.mjs') ||
    HAPPY_CLI_PROCESS_NAMES.has(normalizedName) ||
    isInstalledCliExecutable;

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

/** Windows update admission consumes the canonical fresh census and ancestor traversal. */
export async function findWindowsHappyProcessAncestors(): Promise<HappyProcessInfo[]> {
  if (process.platform !== 'win32') return [];
  const snapshot = await readProcessCensus({
    freshness: 'fresh', pids: [process.pid], includeAncestors: true, scope: 'all', fields: ['argv'],
  });
  if (snapshot.status !== 'ok') throw new Error(`Windows process census is unavailable: ${snapshot.reason}`);
  const index = indexCensus(snapshot.rows);
  const current = index.byPid.get(process.pid);
  if (!current || current.ppid === null) throw new Error('Windows process ancestry is unavailable');
  const ancestors = ancestorsOf(index, process.pid);
  // An omitted parent can have exited, but explicit partial evidence means it was unreadable.
  // Include each observed parent PID so the first missing link cannot hide that failure.
  const requiredPids = new Set([current, ...ancestors].flatMap(row => [row.pid, row.ppid]));
  if (snapshot.partial?.some(partial => requiredPids.has(partial.pid))) {
    throw new Error('Windows process ancestry is incomplete');
  }
  return ancestors.flatMap(row => {
    const classified = classifyHappyProcess(projectDoctorProcessInfo(row));
    const name = normalizeProcessName(row.name);
    // The census redacts foreign command lines. Known OS/service executables
    // can be skipped, but a Happier or JS host may be a dedicated-user daemon.
    if (compareProcessPrincipals(row.principal, current.principal) === 'other'
      && name && !classified && !isJavaScriptHostProcessName(name)) return [];
    if (row.ppid === null || (!row.commandLine?.trim() && !row.argv?.length)) {
      throw new Error(`Cannot inspect Windows ancestor PID ${row.pid}`);
    }
    return classified ? [classified] : [];
  });
}

export async function findAllHappyProcesses(): Promise<HappyProcessInfo[]> {
  const snapshot = await readProcessCensus({ freshness: 'shared', fields: ['argv', 'ownershipEnvironment'] });
  if (snapshot.status !== 'ok') return [];
  return snapshot.rows.flatMap(row => {
    const classified = classifyHappyProcess(projectDoctorProcessInfo(row));
    return classified
      ? [{ ...classified, ...(process.platform === 'win32' && row.argv ? { argv: row.argv } : {}) }]
      : [];
  });
}

export type ProcessByPidClassification =
  | Readonly<{ kind: 'happy'; process: HappyProcessInfo }>
  | Readonly<{ kind: 'not_happy' }>
  | Readonly<{ kind: 'unknown' }>;

export type DaemonLifecycleProcessByPidClassification =
  | Readonly<{ kind: 'daemon'; process: HappyProcessInfo }>
  | Readonly<{ kind: 'not_daemon' }>
  | Readonly<{ kind: 'unknown' }>;

function classifyCensusProcess(row: ProcessCensusRow | undefined): ProcessByPidClassification {
  // Missing command/principal evidence cannot prove an unrelated process for lifecycle replacement.
  if (!row || row.principal === null) return { kind: 'unknown' };
  const processInfo = projectDoctorProcessInfo(row);
  if (!processInfo.cmd) return { kind: 'unknown' };
  const happy = classifyHappyProcess(processInfo);
  return happy ? { kind: 'happy', process: happy } : { kind: 'not_happy' };
}

async function classifyProcessesByPid(pids: readonly number[]): Promise<ReadonlyMap<number, ProcessByPidClassification>> {
  const requested = [...new Set(pids.filter(pid => Number.isSafeInteger(pid) && pid > 0))];
  if (requested.length === 0) return new Map();
  const snapshot = await readProcessCensus({
    freshness: 'fresh', pids: requested, fields: ['argv', 'executablePath', 'ownershipEnvironment'],
  });
  if (snapshot.status !== 'ok') return new Map();
  const rows = new Map(snapshot.rows.map(row => [row.pid, row] as const));
  return new Map(requested.map(pid => [pid, classifyCensusProcess(rows.get(pid))] as const));
}

export async function classifyProcessByPid(pid: number): Promise<ProcessByPidClassification> {
  return (await classifyProcessesByPid([pid])).get(pid) ?? { kind: 'unknown' };
}

export async function findHappyProcessesByPid(pids: readonly number[]): Promise<HappyProcessInfo[]> {
  const classified = await classifyProcessesByPid(pids);
  return [...classified.values()].flatMap(result => result.kind === 'happy' ? [result.process] : []);
}

export async function findHappyProcessByPid(pid: number): Promise<HappyProcessInfo | null> {
  return (await findHappyProcessesByPid([pid]))[0] ?? null;
}

/**
 * Classify whether a PID can own the daemon lifecycle without collapsing a verified unrelated
 * process into the same result as an unreadable process. Lifecycle callers may replace the former
 * while preserving fail-closed behavior for the latter.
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
