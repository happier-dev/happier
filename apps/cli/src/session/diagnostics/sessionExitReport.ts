import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { configuration } from '@/configuration';

export type SessionExitReport = {
  observedAt: number;
  observedBy: 'daemon' | 'session';
  reason: string;
  code?: number | null;
  signal?: string | null;
  terminationKind?: string | null;
  terminationSignal?: string | null;
  terminationRequestedAt?: number | null;
  terminationReason?: string | null;
  stderrTail?: string | null;
  lastRpcMethod?: string | null;
  lastRpcAt?: number | null;
  error?: string | null;
};

async function readExistingReport(path: string): Promise<{ data: Record<string, unknown>; raw: string | null }> {
  try {
    const raw = await readFile(path, 'utf8');
    const parsed = JSON.parse(raw);
    return {
      data: parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? parsed as Record<string, unknown>
        : {},
      raw,
    };
  } catch {
    return { data: {}, raw: null };
  }
}

function readExistingReportSync(path: string): { data: Record<string, unknown>; raw: string | null } {
  try {
    const raw = readFileSync(path, 'utf8');
    const parsed = JSON.parse(raw);
    return {
      data: parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? parsed as Record<string, unknown>
        : {},
      raw,
    };
  } catch {
    return { data: {}, raw: null };
  }
}

/**
 * Persist a small, structured "why did this session stop?" record to disk.
 *
 * This is intentionally local-only so we can keep richer diagnostics without
 * expanding server schema or leaking sensitive details.
 */
export async function writeSessionExitReport(opts: {
  baseDir?: string;
  sessionId?: string | null;
  pid: number;
  report: SessionExitReport;
}): Promise<string> {
  const baseDir = opts.baseDir ?? join(configuration.happyHomeDir, 'logs', 'session-exit');
  const sessionPart = opts.sessionId ? `session-${opts.sessionId}` : 'session-unknown';
  const path = join(baseDir, `${sessionPart}-pid-${opts.pid}.json`);

  const [, existing] = await Promise.all([
    mkdir(baseDir, { recursive: true }),
    readExistingReport(path),
  ]);

  const payload = {
    ...existing.data,
    sessionId: opts.sessionId ?? null,
    pid: opts.pid,
    ...opts.report,
  };

  const serialized = JSON.stringify(payload);
  if (existing.raw !== serialized) {
    await writeFile(path, serialized, 'utf8');
  }
  return path;
}

export function writeSessionExitReportSync(opts: {
  baseDir?: string;
  sessionId?: string | null;
  pid: number;
  report: SessionExitReport;
}): string {
  const baseDir = opts.baseDir ?? join(configuration.happyHomeDir, 'logs', 'session-exit');
  mkdirSync(baseDir, { recursive: true });

  const sessionPart = opts.sessionId ? `session-${opts.sessionId}` : 'session-unknown';
  const path = join(baseDir, `${sessionPart}-pid-${opts.pid}.json`);

  const existing = readExistingReportSync(path);
  const payload = {
    ...existing.data,
    sessionId: opts.sessionId ?? null,
    pid: opts.pid,
    ...opts.report,
  };

  const serialized = JSON.stringify(payload);
  if (existing.raw !== serialized) {
    writeFileSync(path, serialized, 'utf8');
  }
  return path;
}
