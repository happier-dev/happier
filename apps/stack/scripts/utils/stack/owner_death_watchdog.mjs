import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { normalizeStackRuntimeOwnerStartedAt } from './runtime_owner_incarnation.mjs';

const ownerDeathWatchdogRunnerPath = fileURLToPath(new URL('./owner_death_watchdog_runner.mjs', import.meta.url));
export const STACK_OWNER_WATCHDOG_READY = 'happier:stack-owner-watchdog-ready';
let adoptedOwnerWatchdog = null;

function parsePositiveInt(value, fallback = 0) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 1 ? Math.floor(parsed) : fallback;
}

export function spawnStackOwnerDeathWatchdog({
  rootDir,
  stackName,
  baseDir,
  envPath,
  runtimeStatePath,
  ownerPid,
  ownerStartedAt,
  env = process.env,
  pollMs,
  logFile,
  logMaxBytes,
} = {}) {
  const ownerPidNum = parsePositiveInt(ownerPid);
  const ownerStartedAtValue = normalizeStackRuntimeOwnerStartedAt(ownerStartedAt);
  const rootDirValue = String(rootDir ?? '').trim();
  const stackNameValue = String(stackName ?? '').trim();
  const baseDirValue = String(baseDir ?? '').trim();
  const envPathValue = String(envPath ?? '').trim();
  const runtimeStatePathValue = String(runtimeStatePath ?? '').trim();

  if (!ownerPidNum || !ownerStartedAtValue || !rootDirValue || !stackNameValue || !baseDirValue || !runtimeStatePathValue) {
    return null;
  }
  // The replacement gate can adopt this same observer before importing dev.
  // Its normal runtime startup then reuses that process for the same owner.
  if (adoptedOwnerWatchdog?.ownerPid === ownerPidNum && adoptedOwnerWatchdog.ownerStartedAt === ownerStartedAtValue
    && adoptedOwnerWatchdog.baseDir === baseDirValue && adoptedOwnerWatchdog.child.exitCode == null
    && adoptedOwnerWatchdog.child.signalCode == null) return adoptedOwnerWatchdog.child;

  const effectivePollMs = parsePositiveInt(pollMs, 1000);
  const watchesParent = ownerPidNum === process.pid;
  const effectiveLogMaxBytes = parsePositiveInt(logMaxBytes);
  const effectiveLogFile =
    typeof logFile === 'string' && logFile.trim()
      ? logFile.trim()
      : join(baseDirValue, 'logs', 'owner-death-watchdog.log');

  try {
    mkdirSync(dirname(effectiveLogFile), { recursive: true });
  } catch {
    // ignore
  }

  const child = spawn(
    process.execPath,
    [
      ownerDeathWatchdogRunnerPath,
      `--root-dir=${rootDirValue}`,
      `--stack-name=${stackNameValue}`,
      `--base-dir=${baseDirValue}`,
      `--runtime-state-path=${runtimeStatePathValue}`,
      `--owner-pid=${ownerPidNum}`,
      `--owner-started-at=${ownerStartedAtValue}`,
      `--poll-ms=${effectivePollMs}`,
      ...(watchesParent ? ['--owner-ipc=true'] : []),
      ...(envPathValue ? [`--env-path=${envPathValue}`] : []),
      ...(effectiveLogFile ? [`--log-file=${effectiveLogFile}`] : []),
      ...(effectiveLogMaxBytes ? [`--log-max-bytes=${effectiveLogMaxBytes}`] : []),
    ],
    {
      env: {
        ...env,
        ...(stackNameValue ? { HAPPIER_STACK_STACK: stackNameValue } : {}),
        ...(envPathValue ? { HAPPIER_STACK_ENV_FILE: envPathValue } : {}),
      },
      stdio: watchesParent ? ['ignore', 'ignore', 'ignore', 'ipc'] : 'ignore',
      windowsHide: true,
      shell: false,
      detached: process.platform !== 'win32',
    },
  );
  child.ready = new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', (code, signal) => reject(Object.assign(new Error('Stack owner observer exited before adoption'),
      { code: 'ESOURCERESTARTOBSERVEREXITED', exitCode: code, signal })));
    child.on('message', function onReady(message) {
      if (message !== STACK_OWNER_WATCHDOG_READY) return;
      child.off('message', onReady);
      resolve();
    });
  });
  child.ready.catch(() => {});
  if (watchesParent) adoptedOwnerWatchdog = { ownerPid: ownerPidNum, ownerStartedAt: ownerStartedAtValue, baseDir: baseDirValue, child };
  child.channel?.unref();
  child.unref?.();
  return child;
}
