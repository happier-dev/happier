import { createConnection } from 'node:net';
import { getPriority } from 'node:os';
import { constants } from 'node:fs';
import { access, readFile, stat } from 'node:fs/promises';
import { join, posix, resolve } from 'node:path';

import { LINUX_USER_SESSION_ENV_KEYS } from '@/utils/processEnv/environmentKeys';

import { execFileWithDeadline } from '@happier-dev/cli-common/process';
import type { MachineGuardStateV1 } from '@happier-dev/protocol/machines/guard/guardStateV1';
import {
  buildServiceCommandEnv,
  buildSystemdUserRuntimePropertiesArgs,
  HAPPIER_CRITICAL_SLICE_NAME,
} from '@happier-dev/cli-common/service';

export { createHappierLinuxScopeName, parseHappierLinuxScopeName } from '@/processes/ownerTag';

const SYSTEMD_USER_RESOURCE_GOVERNOR_PROBE_TIMEOUT_MS = 1_000;
export const HAPPIER_JOBS_SLICE_NAME = 'happier-jobs.slice';

const HAPPIER_JOBS_SLICE_EXPECTED_PROPERTIES = [
  ['CPUWeight', '50'],
  ['IOWeight', '50'],
] as const;
export function isManagedSessionSlice(slice: string): boolean {
  // Sessions launched by an older daemon retain their original scope after a restart.
  return slice === HAPPIER_CRITICAL_SLICE_NAME || slice === HAPPIER_JOBS_SLICE_NAME;
}

export async function isInSystemdJobsSlice(): Promise<boolean> {
  if (process.platform !== 'linux') return false;
  const cgroup = await readFile('/proc/self/cgroup', 'utf8').catch(() => '');
  const path = /^(?:0:|\d+:name=systemd):([^\n]*)$/mu.exec(cgroup)?.[1];
  return path?.split('/').includes(HAPPIER_JOBS_SLICE_NAME) ?? false;
}

export type SystemdUserScopedLaunchSpec = Readonly<{
  filePath: string;
  args: string[];
  env?: Record<string, string>;
}>;

export type SessionScopeExitCapture = Readonly<{ executable: string; evidencePath: string }>;

export function sessionScopeExitEvidencePath(activeServerDir: string, unit: string): string {
  if (!unit || posix.basename(unit) !== unit || !unit.endsWith('.scope')) throw new Error('Invalid Session scope');
  return join(activeServerDir, `scope-exit-${unit}.json`);
}

export function buildSessionScopeExitLaunchSpec(input: Readonly<{
  launchSpec: SystemdUserScopedLaunchSpec; unit: string; capture: SessionScopeExitCapture;
}>): SystemdUserScopedLaunchSpec {
  return { filePath: input.capture.executable,
    args: ['scope-exec', `--unit=${input.unit}`, `--evidence=${input.capture.evidencePath}`, '--',
      input.launchSpec.filePath, ...input.launchSpec.args],
    ...(input.launchSpec.env ? { env: input.launchSpec.env } : {}),
  };
}

export function shouldUseSystemdUserSessionResourceGovernor(params: Readonly<{
  platform: NodeJS.Platform;
  startupSource: string | undefined;
}>): boolean {
  // Startup source describes lifecycle ownership, not resource policy. Stack/TUI-managed
  // Linux daemons are intentionally labelled "manual" and need the same session isolation.
  return params.platform === 'linux';
}

export type SystemdUserResourceGovernorExecFile = (
  command: string,
  args: readonly string[],
  options: Readonly<{
    timeout: number;
    env: NodeJS.ProcessEnv;
    maxBuffer: number;
  }>,
) => Promise<Readonly<{ stdout: string | Buffer; stderr: string | Buffer }>>;

export async function setGuardSessionMemoryHigh(params: Readonly<{
  unit: string; bytes: number | null; environment?: NodeJS.ProcessEnv;
  execFile?: SystemdUserResourceGovernorExecFile;
}>): Promise<void> {
  await (params.execFile ?? execFileWithDeadline)('systemctl',
    buildSystemdUserRuntimePropertiesArgs(params.unit, [`MemoryHigh=${params.bytes ?? 'infinity'}`]),
    { timeout: SYSTEMD_USER_RESOURCE_GOVERNOR_PROBE_TIMEOUT_MS, env: params.environment ?? process.env, maxBuffer: 16 * 1024 });
}

/** Scope availability does not require a provisioned governor or memory controller. */
export async function readSystemdUserManager(params: Readonly<{
  platform?: NodeJS.Platform;
  environment?: NodeJS.ProcessEnv;
  execFile?: SystemdUserResourceGovernorExecFile;
}> = {}): Promise<Readonly<{ controlGroup: string | undefined; supportsScopeOomPolicy: boolean }> | null> {
  if ((params.platform ?? process.platform) !== 'linux') return null;
  try {
    const result = await (params.execFile ?? execFileWithDeadline)('systemctl', ['--user', 'show', '--property=ControlGroup', '--property=Version'], {
      timeout: SYSTEMD_USER_RESOURCE_GOVERNOR_PROBE_TIMEOUT_MS,
      env: params.environment ?? process.env,
      maxBuffer: 16 * 1024,
    });
    const properties = parseSystemdProperties(String(result.stdout));
    const majorVersion = /^(\d+)(?:\D|$)/u.exec(properties.get('Version') ?? '')?.[1];
    return {
      controlGroup: properties.get('ControlGroup'),
      // The transient scope property was added in systemd v253.
      supportsScopeOomPolicy: majorVersion !== undefined && Number(majorVersion) >= 253,
    };
  } catch {
    return null;
  }
}

export async function readGuardCeilingCapability(params: Readonly<{
  platform?: NodeJS.Platform;
  environment?: NodeJS.ProcessEnv;
  execFile?: SystemdUserResourceGovernorExecFile;
  readFile?: (path: string, encoding: 'utf8') => Promise<string>;
}> = {}): Promise<MachineGuardStateV1['capabilities']['ceiling']> {
  if ((params.platform ?? process.platform) !== 'linux') return { status: 'unavailable', reason: 'not_linux' };
  const manager = await readSystemdUserManager(params);
  if (!manager) return { status: 'unavailable', reason: 'no_user_manager' };
  const { controlGroup } = manager;
  // A live user manager is separate from delegation of the memory controller to its subtree.
  if (controlGroup === undefined || (controlGroup !== '' && !controlGroup.startsWith('/')) || controlGroup.split('/').includes('..')) {
    return { status: 'unavailable', reason: 'no_memory_controller' };
  }
  try {
    const controllers = await (params.readFile ?? readFile)(posix.join('/sys/fs/cgroup', controlGroup, 'cgroup.controllers'), 'utf8');
    return controllers.trim().split(/\s+/).includes('memory')
      ? { status: 'available' } : { status: 'unavailable', reason: 'no_memory_controller' };
  } catch {
    return { status: 'unavailable', reason: 'no_memory_controller' };
  }
}

function hasSystemdUserBus(environment: NodeJS.ProcessEnv): boolean {
  return String(environment.DBUS_SESSION_BUS_ADDRESS ?? '').trim().length > 0;
}

function parseSystemdProperties(raw: string): ReadonlyMap<string, string> {
  const properties = new Map<string, string>();
  for (const line of raw.split('\n')) {
    const delimiter = line.indexOf('=');
    if (delimiter <= 0) continue;
    properties.set(line.slice(0, delimiter).trim(), line.slice(delimiter + 1).trim());
  }
  return properties;
}

type SystemdUserSlicePolicy = Readonly<{
  sliceName: string;
  expectedProperties: readonly (readonly [string, string])[];
  requiredFiniteProperties?: readonly string[];
}>;

function isFinitePositiveSystemdLimit(value: string | undefined): boolean {
  if (!value || value === 'infinity') return false;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0;
}

async function isSystemdUserSliceReady(
  params: Readonly<{
    platform?: NodeJS.Platform;
    environment?: NodeJS.ProcessEnv;
    execFile?: SystemdUserResourceGovernorExecFile;
  }>,
  policy: SystemdUserSlicePolicy,
): Promise<boolean> {
  const platform = params.platform ?? process.platform;
  const environment = params.environment ?? process.env;
  if (platform !== 'linux' || !hasSystemdUserBus(environment)) return false;

  try {
    const execFile = params.execFile ?? execFileWithDeadline;
    const requiredFiniteProperties = policy.requiredFiniteProperties ?? [];
    const result = await execFile('systemctl', [
      '--user',
      'show',
      policy.sliceName,
      '--property=LoadState',
      ...policy.expectedProperties.map(([property]) => `--property=${property}`),
      ...requiredFiniteProperties.map((property) => `--property=${property}`),
    ], {
      timeout: SYSTEMD_USER_RESOURCE_GOVERNOR_PROBE_TIMEOUT_MS,
      env: environment,
      maxBuffer: 16 * 1024,
    });
    const properties = parseSystemdProperties(String(result.stdout));
    return properties.get('LoadState') === 'loaded'
      && policy.expectedProperties.every(([property, expected]) => properties.get(property) === expected)
      && requiredFiniteProperties.every((property) => isFinitePositiveSystemdLimit(properties.get(property)));
  } catch {
    return false;
  }
}

function buildSystemdUserScopedLaunchSpecForSlice(
  params: Readonly<{ launchSpec: SystemdUserScopedLaunchSpec; unit?: string; properties?: readonly string[]; expandEnvironment?: false; collect?: boolean }>,
  sliceName: string,
  scopeArgs: readonly string[],
): SystemdUserScopedLaunchSpec {
  return {
    filePath: 'systemd-run',
    args: [
      '--user',
      '--scope',
      '--quiet',
      ...(params.collect ? ['--collect'] : []),
      ...(params.unit ? [`--unit=${params.unit}`] : []),
      ...(params.properties ?? []).flatMap(property => ['-p', property]),
      ...(params.expandEnvironment === false ? ['--expand-environment=no'] : []),
      `--slice=${sliceName}`,
      ...scopeArgs,
      '--',
      params.launchSpec.filePath,
      ...params.launchSpec.args,
    ],
    ...(params.launchSpec.env ? { env: params.launchSpec.env } : {}),
  };
}

const HAPPIER_JOBS_SLICE_POLICY: SystemdUserSlicePolicy = {
  sliceName: HAPPIER_JOBS_SLICE_NAME,
  expectedProperties: HAPPIER_JOBS_SLICE_EXPECTED_PROPERTIES,
  requiredFiniteProperties: ['MemoryHigh'],
};

const hostJobsSliceReads = new Map<string, Promise<boolean>>();

/**
 * Readiness is shared only while the same manager and slice are being queried.
 * Each launch still owns cancellation and scope admission.
 */
export async function isSystemdUserResourceGovernorReady(params: Readonly<{
  platform?: NodeJS.Platform;
  environment?: NodeJS.ProcessEnv;
  execFile?: SystemdUserResourceGovernorExecFile;
}> = {}): Promise<boolean> {
  const environment = params.environment ?? process.env;
  if ((params.platform ?? process.platform) !== 'linux') return false;
  if (environment !== process.env || params.execFile) {
    return isSystemdUserSliceReady(params, HAPPIER_JOBS_SLICE_POLICY);
  }

  const key = JSON.stringify([
    HAPPIER_JOBS_SLICE_POLICY.sliceName,
    environment.PATH,
    environment.DBUS_SESSION_BUS_ADDRESS,
    environment.XDG_RUNTIME_DIR,
  ]);
  const pending = hostJobsSliceReads.get(key);
  if (pending) return pending;

  const read = isSystemdUserSliceReady({
    ...params,
    execFile: (command, args, options) => execFileWithDeadline(command, args, {
      ...options,
      // A stuck shared reader must exit at the existing deadline even if it ignores SIGTERM.
      terminateOnAbort: async child => { child.kill('SIGKILL'); },
    }),
  }, HAPPIER_JOBS_SLICE_POLICY).finally(() => { hostJobsSliceReads.delete(key); });
  hostJobsSliceReads.set(key, read);
  return read;
}

type SystemdUserManager = NonNullable<Awaited<ReturnType<typeof readSystemdUserManager>>>;
let hostSystemdUserManager: Readonly<{ identity: string; result: Promise<SystemdUserManager | null> }> | undefined;

/** Whether a process listens on the socket. A manager that died without removing it refuses at once. */
function acceptsConnections(socketPath: string): Promise<boolean> {
  return new Promise(settle => {
    const connection = createConnection(socketPath);
    connection.once('connect', () => { connection.destroy(); settle(true); });
    connection.once('error', () => settle(false));
  });
}

/**
 * A manager keeps its control group for its lifetime, and each manager binds its own control
 * socket. Launches therefore ask again only when that socket changes or stops accepting
 * connections; starting `systemctl` before every launch doubled the daemon's process starts.
 */
async function readLaunchSystemdUserManager(params: Readonly<{
  environment: NodeJS.ProcessEnv;
  execFile?: SystemdUserResourceGovernorExecFile;
}>): Promise<SystemdUserManager | null> {
  if (params.execFile) return readSystemdUserManager(params);
  const runtimeDirectory = params.environment.XDG_RUNTIME_DIR
    || (typeof process.getuid === 'function' ? `/run/user/${process.getuid()}` : undefined);
  const socketPath = runtimeDirectory ? posix.join(runtimeDirectory, 'systemd/private') : undefined;
  const socket = socketPath ? await stat(socketPath, { bigint: true }).catch(() => undefined) : undefined;
  if (!socket) {
    // Without either a systemd user private socket or a session D-Bus address,
    // `systemctl --user` cannot reach a user manager; skip spawning it on every launch.
    if (!params.environment.DBUS_SESSION_BUS_ADDRESS) return null;
    return readSystemdUserManager(params);
  }
  const identity = JSON.stringify([runtimeDirectory, params.environment.PATH, params.environment.DBUS_SESSION_BUS_ADDRESS,
    `${socket.dev}:${socket.ino}:${socket.ctimeNs}`]);
  const known = hostSystemdUserManager;
  if (known?.identity === identity && await acceptsConnections(socketPath!)) return known.result;

  const observation = { identity, result: readSystemdUserManager(params) };
  hostSystemdUserManager = observation;
  const result = await observation.result;
  if (result === null && hostSystemdUserManager === observation) hostSystemdUserManager = undefined;
  return result;
}

export type SystemdUserScopeLaunch = Readonly<{
  kind: 'systemd';
  systemdRunPath: string;
  transportEnvironment: Record<string, string>;
  supportsEnvironmentExpansionOption: boolean;
  supportsScopeOomPolicy?: boolean;
}>;

export async function prepareSystemdUserScopeLaunch(params: Readonly<{
  environment: NodeJS.ProcessEnv;
  execFile?: SystemdUserResourceGovernorExecFile;
}>): Promise<SystemdUserScopeLaunch | null> {
  const { environment, execFile } = params;
  if (process.platform !== 'linux') return null;
  const manager = await readLaunchSystemdUserManager(params);
  if (manager?.controlGroup === undefined && !(await isSystemdUserResourceGovernorReady(params))) return null;

  // Resolve from the host PATH. The admitted target can use a different PATH.
  for (const directory of (environment.PATH ?? process.env.PATH ?? '').split(':')) {
    const systemdRunPath = resolve(directory, 'systemd-run');
    try {
      await access(systemdRunPath, constants.X_OK);
      if (!(await stat(systemdRunPath)).isFile()) continue;
    } catch {
      continue;
    }
    const supportsEnvironmentExpansionOption = await supportsSystemdRunEnvironmentExpansionOption({
      systemdRunPath, environment, execFile,
    });
    if (supportsEnvironmentExpansionOption === null) continue;
    const transportEnvironment: Record<string, string> = {};
    for (const key of LINUX_USER_SESSION_ENV_KEYS) {
      const value = environment[key];
      if (value !== undefined) transportEnvironment[key] = value;
    }
    return {
      kind: 'systemd',
      systemdRunPath,
      transportEnvironment,
      supportsEnvironmentExpansionOption,
      supportsScopeOomPolicy: manager?.supportsScopeOomPolicy === true,
    };
  }
  return null;
}

export function buildSystemdUserScopedLaunchSpec(params: Readonly<{
  launchSpec: SystemdUserScopedLaunchSpec;
  purpose?: 'session';
  unit?: string;
  properties?: readonly string[];
  expandEnvironment?: false;
  supportsScopeOomPolicy?: boolean;
  sessionExitCapture?: SessionScopeExitCapture;
}>): SystemdUserScopedLaunchSpec {
  // Raising an inherited nice value requires privileges that agent runners may not have.
  const niceValue = Math.max(10, getPriority());
  const launchSpec = params.sessionExitCapture && params.unit
    ? buildSessionScopeExitLaunchSpec({ launchSpec: params.launchSpec, unit: params.unit, capture: params.sessionExitCapture }) : params.launchSpec;
  // A scope's default OOMPolicy=stop tears down the runner and its agent when the kernel OOM-kills any
  // one process inside it, such as a tool command; with continue only the killed process fails.
  const slice = params.purpose === 'session' ? HAPPIER_CRITICAL_SLICE_NAME : HAPPIER_JOBS_SLICE_NAME;
  return buildSystemdUserScopedLaunchSpecForSlice({ ...params, launchSpec, collect: true }, slice, [
    // An explicit kernel-default weight enables CPU control for these scopes.
    '--property=CPUWeight=100',
    `--nice=${niceValue}`,
    ...(params.supportsScopeOomPolicy ? ['--property=OOMPolicy=continue'] : []),
  ]);
}

/** Older systemd releases already leave scope arguments literal and lack this option. */
export async function supportsSystemdRunEnvironmentExpansionOption(params: Readonly<{
  systemdRunPath: string;
  environment: NodeJS.ProcessEnv;
  execFile?: SystemdUserResourceGovernorExecFile;
}>): Promise<boolean | null> {
  const { systemdRunPath, environment, execFile } = params;
  // The host binary's option table is reusable until the binary changes.
  if (environment !== process.env || execFile) return probeSystemdRunEnvironmentExpansionOption(params);

  const metadata = await stat(systemdRunPath, { bigint: true }).catch(() => undefined);
  if (!metadata) return probeSystemdRunEnvironmentExpansionOption(params);
  const executable = JSON.stringify([systemdRunPath, `${metadata.dev}:${metadata.ino}:${metadata.size}:${metadata.mtimeNs}:${metadata.ctimeNs}`]);
  if (hostSystemdRunOption?.executable === executable) return hostSystemdRunOption.result;

  const observation = { executable, result: probeSystemdRunEnvironmentExpansionOption(params) };
  hostSystemdRunOption = observation;
  const result = await observation.result;
  if (result === null && hostSystemdRunOption === observation) hostSystemdRunOption = undefined;
  return result;
}

let hostSystemdRunOption: Readonly<{ executable: string; result: Promise<boolean | null> }> | undefined;

async function probeSystemdRunEnvironmentExpansionOption(params: Readonly<{
  systemdRunPath: string;
  environment: NodeJS.ProcessEnv;
  execFile?: SystemdUserResourceGovernorExecFile;
}>): Promise<boolean | null> {
  try {
    const result = await (params.execFile ?? execFileWithDeadline)(params.systemdRunPath, ['--help'], {
      timeout: SYSTEMD_USER_RESOURCE_GOVERNOR_PROBE_TIMEOUT_MS,
      env: params.environment,
      maxBuffer: 16 * 1024,
    });
    return String(result.stdout).includes('--expand-environment=');
  } catch { return null; }
}

export async function prepareSystemdUserDaemonLaunch(params: Readonly<{
  launchSpec: SystemdUserScopedLaunchSpec;
  environment: NodeJS.ProcessEnv;
}>): Promise<Readonly<{ launchSpec: SystemdUserScopedLaunchSpec; environment: NodeJS.ProcessEnv }> | null> {
  if (process.platform !== 'linux') return null;
  const environment = buildServiceCommandEnv({
    cmd: 'systemctl', args: ['--user'], env: params.environment, uid: process.getuid?.(),
  });
  if ((await readSystemdUserManager({ environment }))?.controlGroup !== undefined) {
    return {
      launchSpec: buildSystemdUserScopedLaunchSpecForSlice(params, HAPPIER_CRITICAL_SLICE_NAME, []),
      environment,
    };
  }
  if (await isInSystemdJobsSlice()) {
    throw Object.assign(new Error('Cannot start a daemon inside the jobs slice without a reachable systemd user manager.'), {
      code: 'DAEMON_SCOPE_UNAVAILABLE',
    });
  }
  return null;
}
