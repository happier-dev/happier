import { execFile } from 'node:child_process';
import os from 'node:os';
import { promisify } from 'node:util';

import type { MachineTelemetryV1 } from '@happier-dev/protocol';

import { getSleepInhibitionStatus } from '@/integrations/sleepInhibition';

const execFileAsync = promisify(execFile);

const CPU_SAMPLE_TIMEOUT_MS = 3_000;

type CpuTimes = Readonly<{ idle: number; total: number }>;

function readCpuTimes(): CpuTimes {
  let idle = 0;
  let total = 0;
  for (const cpu of os.cpus()) {
    idle += cpu.times.idle;
    total += cpu.times.user + cpu.times.nice + cpu.times.sys + cpu.times.idle + cpu.times.irq;
  }
  return { idle, total };
}

/**
 * System CPU is a delta between samples, so it owns the previous sample. The
 * first heartbeat reports null rather than inventing a value.
 */
export function createCpuUsageSampler(readCpuTimesImpl: () => CpuTimes = readCpuTimes) {
  let previous: CpuTimes | null = null;
  return (): number | null => {
    const current = readCpuTimesImpl();
    const prior = previous;
    previous = current;
    if (!prior) return null;
    const idleDelta = current.idle - prior.idle;
    const totalDelta = current.total - prior.total;
    if (totalDelta <= 0) return null;
    return Math.max(0, Math.min(100, Math.round((1 - idleDelta / totalDelta) * 100)));
  };
}

const WINDOWS_LAST_INPUT_SCRIPT = `
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class HappierLastInput {
  [StructLayout(LayoutKind.Sequential)] public struct LASTINPUTINFO { public uint cbSize; public uint dwTime; }
  [DllImport("user32.dll")] public static extern bool GetLastInputInfo(ref LASTINPUTINFO plii);
  public static uint IdleMilliseconds() {
    LASTINPUTINFO lii = new LASTINPUTINFO();
    lii.cbSize = (uint)Marshal.SizeOf(lii);
    GetLastInputInfo(ref lii);
    return (uint)Environment.TickCount - lii.dwTime;
  }
}
'@
[HappierLastInput]::IdleMilliseconds()
`;

async function readWindowsIdleMs(): Promise<number | null> {
  const { stdout } = await execFileAsync('powershell.exe', [
    '-NoProfile',
    '-NonInteractive',
    '-Command',
    WINDOWS_LAST_INPUT_SCRIPT,
  ], { timeout: CPU_SAMPLE_TIMEOUT_MS, windowsHide: true });
  const value = Number.parseInt(String(stdout).trim(), 10);
  return Number.isFinite(value) && value >= 0 ? value : null;
}

async function readDarwinIdleMs(): Promise<number | null> {
  const { stdout } = await execFileAsync('ioreg', ['-c', 'IOHIDSystem', '-d', '1'], {
    timeout: CPU_SAMPLE_TIMEOUT_MS,
  });
  const match = /"HIDIdleTime"\s*=\s*(\d+)/.exec(String(stdout));
  if (!match) return null;
  const idleNs = Number.parseInt(match[1]!, 10);
  return Number.isFinite(idleNs) ? Math.floor(idleNs / 1_000_000) : null;
}

/**
 * Last screen interaction is the OS idle timer, not a Happier interaction:
 * a user reading the app without touching the machine is still "away".
 */
export async function readLastScreenInteractionAtMs(
  nowMs: number = Date.now(),
  platform: NodeJS.Platform = process.platform,
): Promise<number | null> {
  try {
    const idleMs = platform === 'win32'
      ? await readWindowsIdleMs()
      : platform === 'darwin'
        ? await readDarwinIdleMs()
        : null;
    if (idleMs === null) return null;
    return Math.max(0, nowMs - idleMs);
  } catch {
    return null;
  }
}

export async function sampleMachineTelemetryV1(params: Readonly<{
  nowMs?: number;
  readCpuPercent?: () => number | null;
  readLastInteractionAtMs?: (nowMs: number) => Promise<number | null>;
  readSleepInhibition?: () => ReturnType<typeof getSleepInhibitionStatus>;
}> = {}): Promise<MachineTelemetryV1> {
  const nowMs = params.nowMs ?? Date.now();
  let cpuPercent: number | null = null;
  try {
    cpuPercent = params.readCpuPercent ? params.readCpuPercent() : defaultCpuUsageSampler();
  } catch {
    cpuPercent = null;
  }
  const lastInteractionAtMs = await (params.readLastInteractionAtMs
    ?? ((sampledAtMs: number) => readLastScreenInteractionAtMs(sampledAtMs)))(nowMs);
  const sleepInhibition = (params.readSleepInhibition ?? getSleepInhibitionStatus)();
  return {
    v: 1,
    sampledAtMs: nowMs,
    cpuPercent,
    lastInteractionAtMs,
    sleepInhibition,
  };
}

let defaultCpuUsageSamplerImpl: (() => number | null) | null = null;

function defaultCpuUsageSampler(): number | null {
  defaultCpuUsageSamplerImpl ??= createCpuUsageSampler();
  return defaultCpuUsageSamplerImpl();
}

export function resetMachineTelemetrySamplerForTests(): void {
  defaultCpuUsageSamplerImpl = null;
}
