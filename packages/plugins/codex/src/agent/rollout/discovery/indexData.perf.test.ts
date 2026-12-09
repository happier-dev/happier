import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const fsStats = vi.hoisted(() => ({
  statCalls: 0,
  openCalls: 0,
  readdirCalls: 0,
  realpathCalls: 0,
  activeStats: 0,
  peakConcurrentStats: 0,
  activeOpens: 0,
  peakConcurrentOpens: 0,
  statDelayMs: 0,
  openDelayMs: 0,
  reset() {
    this.statCalls = 0;
    this.openCalls = 0;
    this.readdirCalls = 0;
    this.realpathCalls = 0;
    this.activeStats = 0;
    this.peakConcurrentStats = 0;
    this.activeOpens = 0;
    this.peakConcurrentOpens = 0;
    this.statDelayMs = 0;
    this.openDelayMs = 0;
  },
}));

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    stat: (async (...args: Parameters<typeof actual.stat>) => {
      fsStats.statCalls += 1;
      fsStats.activeStats += 1;
      if (fsStats.activeStats > fsStats.peakConcurrentStats) {
        fsStats.peakConcurrentStats = fsStats.activeStats;
      }
      try {
        if (fsStats.statDelayMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, fsStats.statDelayMs));
        }
        return await actual.stat(...args);
      } finally {
        fsStats.activeStats -= 1;
      }
    }) as typeof actual.stat,
    open: (async (...args: Parameters<typeof actual.open>) => {
      fsStats.openCalls += 1;
      fsStats.activeOpens += 1;
      if (fsStats.activeOpens > fsStats.peakConcurrentOpens) {
        fsStats.peakConcurrentOpens = fsStats.activeOpens;
      }
      try {
        if (fsStats.openDelayMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, fsStats.openDelayMs));
        }
        return await actual.open(...args);
      } finally {
        fsStats.activeOpens -= 1;
      }
    }) as typeof actual.open,
    readdir: (async (...args: Parameters<typeof actual.readdir>) => {
      fsStats.readdirCalls += 1;
      return await actual.readdir(...args);
    }) as typeof actual.readdir,
    realpath: (async (...args: Parameters<typeof actual.realpath>) => {
      fsStats.realpathCalls += 1;
      return await actual.realpath(...args);
    }) as typeof actual.realpath,
  };
});

import {
  discoverCodexRolloutFileOnce,
  readCodexSessionMetaWithStatsFromRollout,
} from './indexData.js';

const roots: string[] = [];

afterEach(async () => {
  fsStats.reset();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

function sessionMetaLine(payload: Record<string, unknown>): string {
  return JSON.stringify({
    timestamp: payload.timestamp ?? '2026-12-08T12:00:01.000Z',
    type: 'session_meta',
    payload,
  });
}

describe('codex rollout indexData performance cost contract', () => {
  it('avoids double tree walk on resumeId miss, bounds concurrent stat/open, and skips redundant pre-open stat', async () => {
    const root = await mkdtemp(join(tmpdir(), 'codex-indexdata-perf-'));
    roots.push(root);
    const dir = join(root, '2026', '12', '08');
    await mkdir(dir, { recursive: true });

    const startedAtMs = Date.parse('2026-12-08T12:00:00.000Z');
    for (let i = 0; i < 20; i += 1) {
      const id = `019c17f4-cb9c-7512-b441-80d453fb00${String(i).padStart(2, '0')}`;
      const sec = String(i).padStart(2, '0');
      await writeFile(
        join(dir, `rollout-2026-12-08T12-00-${sec}-${id}.jsonl`),
        `${sessionMetaLine({ id, timestamp: `2026-12-08T12:00:${sec}.000Z`, cwd: root })}\n`,
      );
    }

    // 1. Uncached readCodexSessionMetaWithStatsFromRollout must not call stat() before open()
    const sampleFile = join(dir, 'rollout-2026-12-08T12-00-00-019c17f4-cb9c-7512-b441-80d453fb0000.jsonl');
    fsStats.reset();
    const metaResult = await readCodexSessionMetaWithStatsFromRollout(sampleFile);
    expect(metaResult.sessionMeta?.id).toBe('019c17f4-cb9c-7512-b441-80d453fb0000');
    expect(metaResult.metadata?.isFile()).toBe(true);
    expect(fsStats.statCalls).toBe(0);
    expect(fsStats.openCalls).toBe(1);

    // 2. Resume fallback must walk the tree ONCE (not twice) and use bounded concurrency
    fsStats.reset();
    fsStats.statDelayMs = 15;
    fsStats.openDelayMs = 15;
    const discovered = await discoverCodexRolloutFileOnce({
      sessionsRootDir: root,
      startedAtMs,
      cwd: root,
      resumeId: '019c17f4-cb9c-7512-b441-ffffffffffff',
      scanLimit: 50,
    });
    expect(discovered).not.toBeNull();
    // Only 4 directories in tree: root, 2026, 12, 08 -> 4 readdirs (not 8 from double collectRolloutFiles)
    expect(fsStats.readdirCalls).toBeLessThanOrEqual(5);
    expect(fsStats.statCalls).toBeLessThanOrEqual(20);
    expect(fsStats.peakConcurrentStats).toBeGreaterThanOrEqual(3);
    expect(fsStats.peakConcurrentOpens).toBeGreaterThanOrEqual(3);
  });

  it('short-circuits isOwnedFreshRootRollout on the first matching scored candidate instead of checking every file', async () => {
    const root = await mkdtemp(join(tmpdir(), 'codex-indexdata-shortcircuit-'));
    roots.push(root);
    const dir = join(root, '2026', '12', '08');
    await mkdir(dir, { recursive: true });

    const startedAtMs = Date.parse('2026-12-08T12:00:00.000Z');
    for (let i = 0; i < 20; i += 1) {
      const id = `019c17f4-cb9c-7512-b441-80d453fa00${String(i).padStart(2, '0')}`;
      const sec = String(i + 1).padStart(2, '0');
      await writeFile(
        join(dir, `rollout-2026-12-08T12-00-${sec}-${id}.jsonl`),
        `${sessionMetaLine({ id, timestamp: `2026-12-08T12:00:${sec}.000Z`, cwd: root })}\n`,
      );
    }

    fsStats.reset();
    const discovered = await discoverCodexRolloutFileOnce({
      sessionsRootDir: root,
      startedAtMs,
      cwd: root,
      scanLimit: 50,
    });
    expect(discovered).not.toBeNull();
    // 1 realpath for expectedCwd + 1 realpath for the winning scored[0] entry (not 21!)
    expect(fsStats.realpathCalls).toBeLessThanOrEqual(2);
  });
});
