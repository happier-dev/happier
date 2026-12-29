import { spawnBackgroundSync } from '@happier-dev/cli-common/process';
import { closeSync, openSync, readFileSync, readSync, statSync } from 'node:fs';

import {
  buildReadWindowsScheduledTaskStatusPowerShellCommand,
  buildServiceCommandEnv,
  parseWindowsScheduledTaskStatusPowerShellJson,
  splitQualifiedWindowsScheduledTaskName,
} from '@happier-dev/cli-common/service';
import { readLaunchdServiceEnabled, readSystemdUnitStatus, type SystemdUnitStatus } from '@happier-dev/cli-common/service/discovery';

import type { DaemonServiceAutostartMode, DaemonServiceInstallEnablement, DaemonServiceMode } from './plan';

export type ServiceHealthSignal = Readonly<{
  runs: number | null;
  lastExitCode: number | null;
  isCrashLooping: boolean;
  lastErrorLine: string | null;
  suspectedCause: SuspectedCause;
  conflictingManualDaemonPid: number | null;
}>;

export type SuspectedCause =
  | 'conflicting_manual_daemon'
  | 'port_in_use'
  | 'auth_missing'
  | 'unknown';

const CRASH_LOOP_RUNS_THRESHOLD = 5;
const ERROR_LINE_MAX_LEN = 200;
const JOURNAL_TAIL_LINES = 40;

export function readBackgroundServiceHealth(params: Readonly<{
  platform: NodeJS.Platform;
  uid: number | null;
  label: string;
  errLogPath: string | null;
  mode?: DaemonServiceMode | null;
  deadlineMs?: number;
}>): ServiceHealthSignal {
  const platformHealth = params.platform === 'darwin'
    ? readLaunchdHealth({ uid: params.uid, label: params.label, deadlineMs: params.deadlineMs })
    : params.platform === 'linux'
      ? readSystemdHealth({ label: params.label, mode: params.mode ?? 'user', uid: params.uid, deadlineMs: params.deadlineMs })
      : { runs: null, lastExitCode: null, isCrashLooping: false, lastErrorLine: null };

  const lastErrorLine = platformHealth.lastErrorLine
    ?? (params.errLogPath ? readLastNonEmptyErrorLine(params.errLogPath) : null);
  const { suspectedCause, conflictingManualDaemonPid } = classifyErrorLine(lastErrorLine);

  return {
    runs: platformHealth.runs,
    lastExitCode: platformHealth.lastExitCode,
    isCrashLooping: platformHealth.isCrashLooping,
    lastErrorLine,
    suspectedCause,
    conflictingManualDaemonPid,
  };
}

/**
 * Whether the service manager is running (or starting) this background service now — the state
 * `service stop` changes: launchd has it bootstrapped (`stop` boots it out), systemd reports it
 * active, activating or reloading (`stop` leaves it inactive), Task Scheduler reports it running.
 * `unknown` when the manager could not be asked.
 */
export type BackgroundServiceActivity = 'active' | 'inactive' | 'unknown';

export function readRunningLinuxUserServicePid(params: Readonly<{
  uid: number;
  label: string;
  definitionPath: string;
}>): number | null {
  const status = tryReadSystemdStatus({
    unitName: normalizeSystemdUnitName(params.label), mode: 'user', uid: params.uid, includeProcess: true,
  });
  if (status?.activeState !== 'active' || status.fragmentPath !== params.definitionPath) return null;
  return status.mainPid && status.mainPid > 0 ? status.mainPid : null;
}

export function readBackgroundServiceActivity(params: Readonly<{
  platform: NodeJS.Platform;
  uid: number | null;
  label: string;
  mode?: DaemonServiceMode | null;
  deadlineMs?: number;
}>): BackgroundServiceActivity {
  if (params.platform === 'darwin') {
    if (params.uid == null) return 'unknown';
    const output = tryReadLaunchctl(params.uid, params.label, params.deadlineMs);
    return output === null ? 'unknown' : output ? 'active' : 'inactive';
  }
  if (params.platform === 'linux') {
    const status = tryReadSystemdStatus({
      unitName: normalizeSystemdUnitName(params.label),
      mode: params.mode ?? 'user',
      uid: params.uid,
      deadlineMs: params.deadlineMs,
    });
    if (!status) return 'unknown';
    const activeState = String(status.activeState ?? '').trim().toLowerCase();
    return activeState === 'active' || activeState === 'activating' || activeState === 'reloading' ? 'active' : 'inactive';
  }
  if (params.platform === 'win32') {
    return tryReadScheduledTaskActivity(params.label, params.deadlineMs);
  }
  return 'unknown';
}

export type BackgroundServiceStartupFailure =
  | 'systemd_failed'
  | 'systemd_auto_restart_failed'
  | 'launchd_unloaded'
  | 'launchd_exited'
  | 'scheduled_task_missing'
  | 'scheduled_task_exited';

/** Positive exit/failure evidence for a finite startup wait; unknown/queued startup is not failure. */
export function readBackgroundServiceStartupFailure(params: Readonly<{
  platform: NodeJS.Platform;
  uid: number | null;
  label: string;
  mode: DaemonServiceMode;
  startedAtMs: number;
  /** A newly bootstrapped launchd job starts at zero; kickstart retains its prior runs. */
  priorLaunchdRuns?: number | null;
  deadlineMs?: number;
}>): BackgroundServiceStartupFailure | null {
  if (params.platform === 'linux') {
    const status = tryReadSystemdStatus({ unitName: normalizeSystemdUnitName(params.label), mode: params.mode, uid: params.uid, deadlineMs: params.deadlineMs });
    if (!status) return null;
    if (status.activeState === 'failed') return 'systemd_failed';
    if (status.subState === 'auto-restart' && isFaultedSystemdUnit(status)) return 'systemd_auto_restart_failed';
    // inactive/dead can be the stop half of a restart. ExecMainStatus and Result
    // may describe the preceding run; neither proves this startup failed while
    // the unit is inactive, activating, or already active/running.
    return null;
  }
  if (params.platform === 'darwin') {
    if (params.uid === null) return null;
    const output = tryReadLaunchctl(params.uid, params.label, params.deadlineMs);
    if (output === null) return null;
    if (!output) return 'launchd_unloaded';
    const state = /^\s*state\s*=\s*(.+)$/m.exec(output)?.[1]?.trim();
    const { runs, lastExitCode } = parseLaunchctlFields(output);
    return (state === 'waiting' || state === 'not running' || state === 'exited')
      && params.priorLaunchdRuns != null && runs !== null && runs > params.priorLaunchdRuns && lastExitCode !== null
      ? 'launchd_exited' : null;
  }
  if (params.platform === 'win32') {
    const status = tryReadScheduledTaskStatus(params.label, false, params.deadlineMs);
    if (!status) return null;
    if (!status.exists) return 'scheduled_task_missing';
    if (status.active || status.stateValue === 2) return null;
    // Task Scheduler can report the preceding run while the accepted /Run is
    // queued. Only completion of this invocation proves its wrapper exited.
    return status.stateValue === 3 && Date.parse(status.lastRunTime) >= params.startedAtMs
      && status.lastTaskResult !== null
      && ![0x41300, 0x41301, 0x41303, 0x41325].includes(status.lastTaskResult)
      ? 'scheduled_task_exited' : null;
  }
  return null;
}

function tryReadScheduledTaskActivity(label: string, deadlineMs?: number): BackgroundServiceActivity {
  const status = tryReadScheduledTaskStatus(label, false, deadlineMs);
  if (!status) return 'unknown';
  return status.exists && status.active ? 'active' : 'inactive';
}

function healthQueryTimeoutMs(defaultTimeoutMs: number, deadlineMs?: number): number {
  return deadlineMs === undefined ? defaultTimeoutMs : Math.min(defaultTimeoutMs, deadlineMs - Date.now());
}

function tryReadScheduledTaskStatus(label: string, includeAutostart = false, deadlineMs?: number) {
  const timeout = healthQueryTimeoutMs(5_000, deadlineMs);
  if (timeout <= 0) return null;
  try {
    const task = splitQualifiedWindowsScheduledTaskName(label);
    const result = spawnBackgroundSync('powershell.exe', [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      buildReadWindowsScheduledTaskStatusPowerShellCommand({ ...task, includeAutostart }),
    ], { encoding: 'utf-8', timeout });
    return result.status === 0 ? parseWindowsScheduledTaskStatusPowerShellJson(String(result.stdout ?? '')) : null;
  } catch {
    return null;
  }
}

/** Linger applies to an active unit with persistent systemd enablement. */
export function isRunningEnabledLinuxUserService(params: Readonly<{
  uid: number;
  label: string;
  deadlineMs?: number;
}>): boolean {
  const status = tryReadSystemdStatus({
    unitName: normalizeSystemdUnitName(params.label), mode: 'user', uid: params.uid,
    includeEnablement: true, deadlineMs: params.deadlineMs,
  });
  return status?.activeState === 'active' && status.unitFileState === 'enabled';
}

/** Effective login trigger, not merely the last preference written in the definition. */
export function readBackgroundServiceAutostartMode(params: Readonly<{
  platform: NodeJS.Platform;
  uid: number | null;
  label: string;
  mode?: DaemonServiceMode | null;
  installedMode: DaemonServiceAutostartMode | null;
  deadlineMs?: number;
}>): DaemonServiceAutostartMode | null {
  return readBackgroundServiceLoginState(params).autostart;
}

/** OS enablement is independent of a definition's at-login/on-demand trigger. */
export function readBackgroundServiceEnablement(params: Readonly<{
  platform: NodeJS.Platform;
  uid: number | null;
  label: string;
  mode?: DaemonServiceMode | null;
  deadlineMs?: number;
}>): DaemonServiceInstallEnablement | null {
  return readBackgroundServiceLoginState({ ...params, installedMode: null }).enablement;
}

function readBackgroundServiceLoginState(params: Readonly<{
  platform: NodeJS.Platform;
  uid: number | null;
  label: string;
  mode?: DaemonServiceMode | null;
  installedMode: DaemonServiceAutostartMode | null;
  deadlineMs?: number;
}>): Readonly<{ enablement: DaemonServiceInstallEnablement | null; autostart: DaemonServiceAutostartMode | null }> {
  const unknown = { enablement: null, autostart: null };
  if (params.platform === 'linux') {
    const state = tryReadSystemdStatus({ unitName: normalizeSystemdUnitName(params.label), mode: params.mode ?? 'user', uid: params.uid, includeEnablement: true, deadlineMs: params.deadlineMs })?.unitFileState;
    if (state === 'enabled' || state === 'enabled-runtime') return { enablement: 'enabled', autostart: 'at-login' };
    if (state === 'disabled') return { enablement: 'disabled', autostart: 'on-demand' };
    return unknown;
  }
  if (params.platform === 'win32') {
    const status = tryReadScheduledTaskStatus(params.label, true, params.deadlineMs);
    if (!status?.exists) return unknown;
    if (!status.enabled) return { enablement: 'disabled', autostart: 'on-demand' };
    return { enablement: 'enabled', autostart: typeof status.autostart === 'boolean' ? status.autostart ? 'at-login' : 'on-demand' : null };
  }
  if (params.platform === 'darwin' && params.uid !== null) {
    const timeout = healthQueryTimeoutMs(2_000, params.deadlineMs);
    if (timeout <= 0) return unknown;
    const args = ['print-disabled', `gui/${params.uid}`];
    try {
      const result = spawnBackgroundSync('launchctl', args, { encoding: 'utf-8', timeout, env: buildServiceCommandEnv({ cmd: 'launchctl', args, env: process.env }) });
      if (result.status !== 0) return unknown;
      const enabled = readLaunchdServiceEnabled({ output: String(result.stdout ?? '').trim() || null, label: params.label });
      return enabled === false ? { enablement: 'disabled', autostart: 'on-demand' } : enabled === true ? { enablement: 'enabled', autostart: params.installedMode } : unknown;
    } catch {
      return unknown;
    }
  }
  return unknown;
}

function readLaunchdHealth(params: Readonly<{
  uid: number | null;
  label: string;
  deadlineMs?: number;
}>): Pick<ServiceHealthSignal, 'runs' | 'lastExitCode' | 'isCrashLooping' | 'lastErrorLine'> {
  const launchctlOutput = params.uid != null ? tryReadLaunchctl(params.uid, params.label, params.deadlineMs) : '';
  const { runs, lastExitCode } = parseLaunchctlFields(launchctlOutput ?? '');
  return {
    runs,
    lastExitCode,
    isCrashLooping: (runs !== null && runs >= CRASH_LOOP_RUNS_THRESHOLD)
      && (lastExitCode !== null && lastExitCode !== 0),
    lastErrorLine: null,
  };
}

function readSystemdHealth(params: Readonly<{
  label: string;
  mode: DaemonServiceMode;
  uid: number | null;
  deadlineMs?: number;
}>): Pick<ServiceHealthSignal, 'runs' | 'lastExitCode' | 'isCrashLooping' | 'lastErrorLine'> {
  const unitName = normalizeSystemdUnitName(params.label);
  const status = tryReadSystemdStatus({ unitName, mode: params.mode, uid: params.uid, deadlineMs: params.deadlineMs });
  const runs = status?.nRestarts ?? null;
  const lastExitCode = status?.execMainStatus ?? null;
  const faulted = status !== null && isFaultedSystemdUnit(status);
  return {
    runs,
    lastExitCode,
    isCrashLooping: runs !== null
      && runs >= CRASH_LOOP_RUNS_THRESHOLD
      && faulted,
    lastErrorLine: faulted
      ? tryReadJournalctlLastErrorLine({ unitName, mode: params.mode, uid: params.uid, deadlineMs: params.deadlineMs })
      : null,
  };
}

function normalizeSystemdUnitName(label: string): string {
  const trimmed = String(label ?? '').trim();
  return trimmed.endsWith('.service') ? trimmed : `${trimmed}.service`;
}

function systemdScopeArgs(mode: DaemonServiceMode): readonly string[] {
  return mode === 'system' ? [] : ['--user'];
}

function tryReadLaunchctl(uid: number, label: string, deadlineMs?: number): string | null {
  const timeout = healthQueryTimeoutMs(2_000, deadlineMs);
  if (timeout <= 0) return null;
  try {
    const args = ['print', `gui/${uid}/${label}`];
    const result = spawnBackgroundSync('launchctl', args, {
      encoding: 'utf-8',
      timeout,
      env: buildServiceCommandEnv({ cmd: 'launchctl', args, env: process.env }),
    });
    if (result.error || result.status === null) return null;
    if (result.status !== 0) {
      return String(result.stderr ?? '').trim().startsWith(`Could not find service "${label}" in domain for `) ? '' : null;
    }
    return String(result.stdout ?? '');
  } catch {
    return null;
  }
}

function tryReadSystemdStatus(params: Readonly<{
  unitName: string;
  mode: DaemonServiceMode;
  uid: number | null;
  includeEnablement?: boolean;
  includeProcess?: boolean;
  deadlineMs?: number;
}>): SystemdUnitStatus | null {
  const timeout = healthQueryTimeoutMs(2_000, params.deadlineMs);
  if (timeout <= 0) return null;
  const args = [
    ...systemdScopeArgs(params.mode),
    'show',
    params.unitName,
    `--property=Result,ExecMainStatus,NRestarts,ActiveState,SubState${params.includeEnablement ? ',UnitFileState' : ''}${params.includeProcess ? ',FragmentPath,MainPID' : ''}`,
    '--no-pager',
  ];
  try {
    const result = spawnBackgroundSync('systemctl', args, {
      encoding: 'utf-8',
      timeout,
      env: buildServiceCommandEnv({ cmd: 'systemctl', args, env: process.env, uid: params.uid }),
    });
    if (result.status !== 0) return null;
    return readSystemdUnitStatus({ output: String(result.stdout ?? '') });
  } catch {
    return null;
  }
}

function tryReadJournalctlLastErrorLine(params: Readonly<{
  unitName: string;
  mode: DaemonServiceMode;
  uid: number | null;
  deadlineMs?: number;
}>): string | null {
  const timeout = healthQueryTimeoutMs(2_000, params.deadlineMs);
  if (timeout <= 0) return null;
  const args = [
    ...systemdScopeArgs(params.mode),
    '-u',
    params.unitName,
    '-n',
    String(JOURNAL_TAIL_LINES),
    '--no-pager',
  ];
  try {
    const result = spawnBackgroundSync('journalctl', args, {
      encoding: 'utf-8',
      timeout,
      env: buildServiceCommandEnv({ cmd: 'journalctl', args, env: process.env, uid: params.uid }),
    });
    if (result.status !== 0) return null;
    return readLastNonEmptyErrorLineFromText(String(result.stdout ?? ''));
  } catch {
    return null;
  }
}

function isFaultedSystemdUnit(status: SystemdUnitStatus): boolean {
  const result = String(status.result ?? '').trim().toLowerCase();
  const activeState = String(status.activeState ?? '').trim().toLowerCase();
  const subState = String(status.subState ?? '').trim().toLowerCase();
  if (status.execMainStatus !== null && status.execMainStatus !== 0) return true;
  if (result && result !== 'success') return true;
  return activeState === 'failed' || subState === 'failed';
}

function parseLaunchctlFields(output: string): { runs: number | null; lastExitCode: number | null } {
  if (!output) return { runs: null, lastExitCode: null };
  const runsMatch = output.match(/^\s*runs\s*=\s*(\d+)/m);
  const exitMatch = output.match(/^\s*last exit code\s*=\s*(-?\d+)/m);
  return {
    runs: runsMatch ? Number(runsMatch[1]) : null,
    lastExitCode: exitMatch ? Number(exitMatch[1]) : null,
  };
}

function readLastNonEmptyErrorLine(filePath: string): string | null {
  try {
    const stats = statSync(filePath);
    const readSize = Math.min(stats.size, 16 * 1024);
    const fd = openSync(filePath, 'r');
    try {
      const buf = Buffer.alloc(readSize);
      readSync(fd, buf, 0, readSize, Math.max(0, stats.size - readSize));
      return readLastNonEmptyErrorLineFromText(buf.toString('utf-8'));
    } finally {
      closeSync(fd);
    }
  } catch {
    try {
      return readLastNonEmptyErrorLineFromText(readFileSync(filePath, 'utf-8'));
    } catch {
      return null;
    }
  }
}

function readLastNonEmptyErrorLineFromText(text: string): string | null {
  const lines = text.split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i].trim();
    if (!line) continue;
    if (line.startsWith('(Use `node --trace-deprecation')) continue;
    if (line.includes('DeprecationWarning:')) continue;
    return line.length > ERROR_LINE_MAX_LEN
      ? `${line.slice(0, ERROR_LINE_MAX_LEN - 3)}...`
      : line;
  }
  return null;
}

function classifyErrorLine(line: string | null): { suspectedCause: SuspectedCause; conflictingManualDaemonPid: number | null } {
  if (!line) return { suspectedCause: 'unknown', conflictingManualDaemonPid: null };
  if (/Another manually started daemon is already running/i.test(line)) {
    const pidMatch = line.match(/pid\s+(\d+)/i);
    return {
      suspectedCause: 'conflicting_manual_daemon',
      conflictingManualDaemonPid: pidMatch ? Number(pidMatch[1]) : null,
    };
  }
  if (/EADDRINUSE|already in use|address already in use/i.test(line)) {
    return { suspectedCause: 'port_in_use', conflictingManualDaemonPid: null };
  }
  if (/not authenticated|unauthorized|401|403/i.test(line)) {
    return { suspectedCause: 'auth_missing', conflictingManualDaemonPid: null };
  }
  return { suspectedCause: 'unknown', conflictingManualDaemonPid: null };
}
