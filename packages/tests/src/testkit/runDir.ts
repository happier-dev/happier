import { mkdirSync, statfsSync } from 'node:fs';
import { delimiter, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { projectLogsDir } from './paths';
import { sweepE2eRunLogs } from '../../../../scripts/testing/evidenceRetention.mjs';

function safeSegment(value: string): string {
  return value
    .trim()
    .replaceAll(/[^a-zA-Z0-9._-]+/g, '-')
    .replaceAll(/-+/g, '-')
    .replaceAll(/(^-|-$)/g, '')
    .slice(0, 120);
}

export type RunDirs = {
  runId: string;
  runDir: string;
  testDir: (testName: string) => string;
};

function resolveMinFreeDiskMb(): number {
  const raw = (
    process.env.HAPPIER_E2E_MIN_FREE_DISK_MB ??
    process.env.HAPPY_E2E_MIN_FREE_DISK_MB ??
    ''
  ).trim();
  if (!raw) return 0;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed < 0) return 0;
  return Math.min(parsed, 10_000_000);
}

function assertRunLogsFreeDisk(params: { logsDir: string }): void {
  const minFreeMb = resolveMinFreeDiskMb();
  if (minFreeMb <= 0) return;

  let freeBytes = 0n;
  try {
    const stats = statfsSync(params.logsDir, { bigint: true });
    freeBytes = stats.bsize * stats.bavail;
  } catch {
    return;
  }

  const minFreeBytes = BigInt(minFreeMb) * 1024n * 1024n;
  if (freeBytes >= minFreeBytes) return;

  const freeMb = Number(freeBytes / (1024n * 1024n));
  throw new Error(
    `Insufficient disk space for provider run logs: have ~${freeMb} MiB, require at least ${minFreeMb} MiB (set HAPPIER_E2E_MIN_FREE_DISK_MB to adjust).`,
  );
}

export function createRunDirs(opts?: { runLabel?: string; logsDir?: string }): RunDirs {
  const stamp = new Date().toISOString().replaceAll(':', '-').replaceAll('.', '-');
  const label = opts?.runLabel ? safeSegment(opts.runLabel) : 'run';
  const runId = `${stamp}-${label}-${randomUUID().slice(0, 8)}`;
  // The runner's handoff scopes logs without changing shared setup cache selection.
  const ownedRunLogsDir = process.env.HAPPIER_E2E_LOGS_DIR === undefined
    ? process.env.HAPPIER_E2E_OWNED_RUN_LOGS_DIR
    : undefined;
  const logsDir = resolve(opts?.logsDir ?? ownedRunLogsDir ?? projectLogsDir());
  mkdirSync(logsDir, { recursive: true });
  assertRunLogsFreeDisk({ logsDir });
  const runDir = resolve(logsDir, runId);
  mkdirSync(runDir, { recursive: true });
  // A workspace in here is not part of the repository around it, unless a test makes one of its own. Otherwise a
  // Session records that whole checkout before it takes the next message.
  process.env.GIT_CEILING_DIRECTORIES = [...new Set([
    ...(process.env.GIT_CEILING_DIRECTORIES ?? '').split(delimiter).filter(Boolean), logsDir,
  ])].join(delimiter);
  // The heartbeat already swept the shared root before handing off an owned
  // capture. Direct callers use the same policy at their allocation boundary.
  if (!ownedRunLogsDir || logsDir !== resolve(ownedRunLogsDir)) {
    try { sweepE2eRunLogs(logsDir); }
    catch (error) { console.warn('[tests] run-log retention failed', error); }
  }

  return {
    runId,
    runDir,
    testDir: (testName: string) => {
      const dir = resolve(runDir, safeSegment(testName));
      mkdirSync(dir, { recursive: true });
      return dir;
    },
  };
}
