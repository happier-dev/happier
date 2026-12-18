import { execFileSync, spawn, type ChildProcess } from 'node:child_process';

import type {
  MachineSleepInhibitionProvider,
  MachineSleepInhibitionStatusV1,
} from '@happier-dev/protocol';

import { logger } from '@/ui/logger';
import { configuration } from '@/configuration';
import { isCaffeinateRunning, startCaffeinate, stopCaffeinate } from './caffeinate';

/**
 * Canonical sleep-inhibition owner for the machine runtime.
 *
 * macOS keeps using the existing `caffeinate` integration. Windows has no
 * equivalent command-line flag, so an owned PowerShell process asserts
 * `SetThreadExecutionState` until it exits. A machine that already runs
 * PowerToys Awake is reported as such instead of starting a second inhibitor.
 */

type OwnedInhibitor = Readonly<{
  provider: MachineSleepInhibitionProvider;
  child: ChildProcess | null;
}>;

const WINDOWS_EXECUTION_STATE_SCRIPT = `
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class HappierExecutionState {
  [DllImport("kernel32.dll", SetLastError = true)]
  public static extern uint SetThreadExecutionState(uint esFlags);
}
'@
[HappierExecutionState]::SetThreadExecutionState([uint32]2147483651) | Out-Null
while ($true) { Start-Sleep -Seconds 30 }
`;

let owned: OwnedInhibitor | null = null;
let startedAtMs: number | null = null;
let holdUntilMs: number | null = null;
let stopping: Promise<void> | null = null;
let powerToysDetected = false;

/**
 * Node's `setTimeout` delay is a signed 32-bit integer; a longer delay fires
 * immediately. Promotion windows can accumulate beyond that ceiling, so the
 * expiry timer re-arms itself against the current `holdUntilMs`.
 */
const EXPIRY_TIMER_MAX_DELAY_MS = 2_147_000_000;
let expiryTimer: ReturnType<typeof setTimeout> | null = null;

function clearExpiryTimer(): void {
  if (!expiryTimer) return;
  clearTimeout(expiryTimer);
  expiryTimer = null;
}

/**
 * Expiry only ends the guaranteed window. The inhibitor itself stays active
 * while the daemon runs (it is stopped by daemon shutdown), so an elapsed
 * extension reports no guarantee instead of releasing sleep inhibition.
 */
function clearExpiredGuarantee(): void {
  if (holdUntilMs === null || Date.now() < holdUntilMs) return;
  holdUntilMs = null;
  clearExpiryTimer();
}

function armExpiryTimer(): void {
  clearExpiryTimer();
  if (holdUntilMs === null) return;
  const remainingMs = holdUntilMs - Date.now();
  if (remainingMs <= 0) {
    clearExpiredGuarantee();
    return;
  }
  expiryTimer = setTimeout(() => {
    expiryTimer = null;
    if (holdUntilMs === null) return;
    if (Date.now() < holdUntilMs) {
      armExpiryTimer();
      return;
    }
    holdUntilMs = null;
  }, Math.min(remainingMs, EXPIRY_TIMER_MAX_DELAY_MS));
  expiryTimer.unref?.();
}

function isPowerToysAwakeRunning(): boolean {
  if (process.platform !== 'win32') return false;
  try {
    const output = execFileSync('tasklist.exe', ['/FI', 'IMAGENAME eq PowerToys.Awake.exe', '/NH'], {
      encoding: 'utf8',
      timeout: 2_000,
      windowsHide: true,
    });
    return output.toLowerCase().includes('powertoys.awake.exe');
  } catch {
    return false;
  }
}

function spawnWindowsExecutionState(): ChildProcess | null {
  try {
    const child = spawn('powershell.exe', [
      '-NoProfile',
      '-NonInteractive',
      '-WindowStyle',
      'Hidden',
      '-Command',
      WINDOWS_EXECUTION_STATE_SCRIPT,
    ], {
      stdio: 'ignore',
      windowsHide: true,
      detached: false,
    });
    child.on('error', (error) => {
      logger.debug('[sleepInhibition] Windows execution state helper failed', error);
      if (owned?.child === child) owned = null;
    });
    child.on('exit', () => {
      if (owned?.child === child) {
        owned = null;
        startedAtMs = null;
      }
    });
    return child;
  } catch (error) {
    logger.debug('[sleepInhibition] Failed to start Windows execution state helper', error);
    return null;
  }
}

function startProvider(): OwnedInhibitor | null {
  if (configuration.disableCaffeinate) {
    logger.debug('[sleepInhibition] Sleep inhibition disabled via HAPPIER_DISABLE_CAFFEINATE');
    return null;
  }
  if (process.platform === 'darwin') {
    return startCaffeinate() ? { provider: 'caffeinate', child: null } : null;
  }
  if (process.platform === 'win32') {
    powerToysDetected = isPowerToysAwakeRunning();
    if (powerToysDetected) {
      // PowerToys Awake owns the inhibition; we only report it and never kill it.
      return { provider: 'powertoys_awake', child: null };
    }
    const child = spawnWindowsExecutionState();
    return child ? { provider: 'windows_execution_state', child } : null;
  }
  return null;
}

export function startSleepInhibition(): MachineSleepInhibitionStatusV1 {
  if (getSleepInhibitionStatus().active) return getSleepInhibitionStatus();
  owned = startProvider();
  if (!owned) {
    startedAtMs = null;
    return getSleepInhibitionStatus();
  }
  startedAtMs = Date.now();
  return getSleepInhibitionStatus();
}

export async function stopSleepInhibition(): Promise<void> {
  if (stopping) return stopping;
  clearExpiryTimer();
  stopping = (async () => {
    const current = owned;
    owned = null;
    startedAtMs = null;
    holdUntilMs = null;
    powerToysDetected = false;
    if (current?.child) {
      try {
        current.child.kill();
      } catch {
        // The helper exits with its parent; failure to signal is not actionable.
      }
    }
    if (current?.provider === 'caffeinate') {
      await stopCaffeinate().catch(() => {});
    }
  })().finally(() => {
    stopping = null;
  });
  return stopping;
}

/**
 * Extend the guaranteed keep-awake window and make sure an inhibitor is active.
 *
 * Minutes accumulate onto the current window instead of replacing it: two taps
 * of "1 hour" promise two hours. An elapsed previous window only clears its
 * guarantee; the inhibitor stays active while the daemon runs.
 */
export async function extendSleepInhibition(minutes: number): Promise<MachineSleepInhibitionStatusV1> {
  const normalizedMinutes = Math.max(1, Math.trunc(minutes));
  if (stopping) await stopping;
  clearExpiredGuarantee();
  const nowMs = Date.now();
  holdUntilMs = Math.max(nowMs, holdUntilMs ?? nowMs) + normalizedMinutes * 60_000;
  if (!getSleepInhibitionStatus().active) {
    startSleepInhibition();
  }
  armExpiryTimer();
  return getSleepInhibitionStatus();
}

export function getSleepInhibitionStatus(): MachineSleepInhibitionStatusV1 {
  const active = stopping === null && Boolean(owned || isCaffeinateRunning());
  if (!active) {
    return {
      v: 1,
      active: false,
      provider: 'none',
      startedAtMs: null,
      expiresAtMs: null,
    };
  }
  const provider = owned?.provider
    ?? (isCaffeinateRunning() ? 'caffeinate' : 'none');
  return {
    v: 1,
    active: true,
    provider,
    startedAtMs,
    expiresAtMs: holdUntilMs,
  };
}

export function resetSleepInhibitionForTests(): void {
  clearExpiryTimer();
  owned = null;
  startedAtMs = null;
  holdUntilMs = null;
  powerToysDetected = false;
}
