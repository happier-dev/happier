import { spawn, type ChildProcess, type SpawnOptions } from 'child_process';
import { randomUUID } from 'node:crypto';

import { getReleaseRingCatalogEntry } from '@happier-dev/release-runtime/releaseRings';
import { configuration, resolveCliHappyHomeDir } from '@/configuration';
import { closeSync, mkdirSync, openSync } from 'node:fs';
import { join } from 'node:path';
import { writeConsoleErrorBestEffort } from '@/utils/writeConsoleBestEffort';
import { DAEMON_STDERR_LOG_PATH_ENV, DAEMON_STDERR_LOG_SUFFIX } from '@/utils/logs/logRetention';
import { createTimestampForFilename } from '@/utils/logs/logFileName';
import type { DaemonStartupSource } from '@/daemon/ownership/daemonOwnershipMetadata';
import {
  buildSystemdUserCriticalScopedLaunchSpec,
  isSystemdUserCriticalResourceGovernorReady,
} from '@/daemon/platform/linux/systemdUserResourceGovernor';
import { toPowerShellStringLiteral } from '@/utils/powerShellCommand';
import {
  parsePowerShellStartProcessPid,
} from '@/daemon/platform/windows/visibleConsoleSpawn';
import { resolveDaemonLaunchSpec } from './resolveDaemonLaunchSpec';

function shouldForwardDetachedDaemonEnvKey(key: string): boolean {
  const normalized = String(key ?? '').trim();
  return normalized.startsWith('HAPPIER_');
}

function buildWindowsDetachedDaemonCreateInvocation(params: Readonly<{
  filePath: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  cwd: string;
  stderrPath?: string;
}>): Readonly<{ command: string; args: string[] }> {
  const forwardedEnvAssignments = Object.entries(params.env)
    .flatMap(([key, value]) => (
      shouldForwardDetachedDaemonEnvKey(key) && typeof value === 'string' && value.length > 0
        ? [`$env:${key} = ${toPowerShellStringLiteral(value)};`]
        : []
    ));

  const argsArrayLiteral = `@(${params.args.map((arg) => toPowerShellStringLiteral(arg)).join(', ')})`;
  const script = [
    '$ErrorActionPreference = "Stop";',
    ...forwardedEnvAssignments,
    `$p = Start-Process -FilePath ${toPowerShellStringLiteral(params.filePath)} -ArgumentList ${argsArrayLiteral} -WorkingDirectory ${toPowerShellStringLiteral(params.cwd)} -WindowStyle Hidden${params.stderrPath ? ` -RedirectStandardOutput 'NUL' -RedirectStandardError ${toPowerShellStringLiteral(params.stderrPath)}` : ''} -PassThru;`,
    'Write-Output $p.Id;',
  ].join(' ');

  return {
    command: 'powershell.exe',
    args: ['-NoProfile', '-NonInteractive', '-Command', script],
  };
}

async function spawnWindowsDetachedDaemonStartSync(params: Readonly<{
  filePath: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  cwd?: string;
  stderrPath?: string;
}>): Promise<ChildProcess> {
  const workingDirectory = typeof params.cwd === 'string' && params.cwd.trim().length > 0
    ? params.cwd
    : process.cwd();
  const invocation = buildWindowsDetachedDaemonCreateInvocation({
    filePath: params.filePath,
    args: params.args,
    env: params.env,
    cwd: workingDirectory,
    stderrPath: params.stderrPath,
  });

  return await new Promise((resolve, reject) => {
    const child = spawn(invocation.command, invocation.args, {
      cwd: workingDirectory,
      env: params.env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });

    let stdout = '';
    let stderr = '';

    child.stdout?.on('data', (data) => {
      stdout += Buffer.isBuffer(data) ? data.toString('utf8') : String(data);
    });
    child.stderr?.on('data', (data) => {
      stderr += Buffer.isBuffer(data) ? data.toString('utf8') : String(data);
    });

    child.once('error', (error) => {
      reject(error instanceof Error ? error : new Error('Failed to spawn PowerShell launcher'));
    });

    child.once('close', (code) => {
      if (code !== 0) {
        reject(new Error(`PowerShell launcher exited with code ${code}: ${(stderr || stdout).trim()}`.trim()));
        return;
      }

      const pid = parsePowerShellStartProcessPid(stdout);
      if (typeof pid === 'number' && Number.isInteger(pid) && pid > 0) {
        resolve(child);
        return;
      }

      reject(new Error(`Failed to parse detached daemon pid from PowerShell output: ${stdout.trim()}`));
    });
  });
}

export async function spawnDetachedDaemonStartSync(
  options: Readonly<SpawnOptions & { startupSource?: DaemonStartupSource }> = {},
): Promise<ChildProcess> {
  const { startupSource, ...spawnOptions } = options;
  const launchEnv = spawnOptions.env ?? process.env;
  const launchSpec = await resolveDaemonLaunchSpec(['daemon', 'start-sync'], launchEnv);
  const env = {
    ...launchEnv,
    ...(launchSpec.env ?? {}),
  };

  // Detached daemon is typically spawned via `node <entry> daemon start-sync`, so argv no longer encodes
  // the shim name (`hprev`/`hdev`). Force the lane into the child environment so daemon state files are
  // scoped per public release channel.
  if (!String(env.HAPPIER_PUBLIC_RELEASE_CHANNEL ?? '').trim()) {
    env.HAPPIER_PUBLIC_RELEASE_CHANNEL = getReleaseRingCatalogEntry(configuration.publicReleaseRing).publicLabel;
  }
  if (startupSource) {
    env.HAPPIER_DAEMON_STARTUP_SOURCE = startupSource;
  } else if (!String(env.HAPPIER_DAEMON_STARTUP_SOURCE ?? '').trim()) {
    env.HAPPIER_DAEMON_STARTUP_SOURCE = startupSource ?? 'manual';
  }
  if (startupSource === 'self-restart') {
    if (!String(env.HAPPIER_DAEMON_SELF_RESTART_CORRELATION_ID ?? '').trim()) {
      env.HAPPIER_DAEMON_SELF_RESTART_CORRELATION_ID = `self-restart-${randomUUID()}`;
    }
    if (!String(env.HAPPIER_DAEMON_SELF_RESTART_DEADLINE_MS ?? '').trim()) {
      env.HAPPIER_DAEMON_SELF_RESTART_DEADLINE_MS = String(Date.now() + 60_000);
    }
  }

  const scopedLaunchSpec = process.platform !== 'win32'
    && await isSystemdUserCriticalResourceGovernorReady({ environment: env })
    ? buildSystemdUserCriticalScopedLaunchSpec({
      launchSpec: {
        filePath: launchSpec.filePath,
        args: launchSpec.args,
      },
    })
    : launchSpec;

  const logsDir = join(resolveCliHappyHomeDir(env), 'logs');
  // The launching PID can be a wrapper. The daemon appends its own PID on startup.
  const stderrPath = join(logsDir, `${createTimestampForFilename()}-${randomUUID()}${DAEMON_STDERR_LOG_SUFFIX}`);
  let stderrFd: number | undefined;
  try {
    mkdirSync(logsDir, { recursive: true, mode: 0o700 });
    stderrFd = openSync(stderrPath, 'ax', 0o600);
    env[DAEMON_STDERR_LOG_PATH_ENV] = stderrPath;
  } catch {
    delete env[DAEMON_STDERR_LOG_PATH_ENV];
    writeConsoleErrorBestEffort('Daemon stderr capture unavailable, continuing without a capture.');
  }
  try {
    if (process.platform === 'win32') {
      // Windows Start-Process owns the child's inherited file handle. It stays
      // writable after PowerShell exits and needs no pipe-forwarding process.
      if (stderrFd !== undefined) closeSync(stderrFd);
      return await spawnWindowsDetachedDaemonStartSync({
        filePath: launchSpec.filePath,
        args: launchSpec.args,
        env,
        cwd: typeof spawnOptions.cwd === 'string' ? spawnOptions.cwd : undefined,
        stderrPath: env[DAEMON_STDERR_LOG_PATH_ENV],
      });
    }
    return spawn(scopedLaunchSpec.filePath, scopedLaunchSpec.args, {
      ...spawnOptions,
      env,
      detached: true,
      stdio: ['ignore', 'ignore', stderrFd ?? 'ignore'],
    });
  } finally {
    if (process.platform !== 'win32' && stderrFd !== undefined) closeSync(stderrFd);
  }
}
