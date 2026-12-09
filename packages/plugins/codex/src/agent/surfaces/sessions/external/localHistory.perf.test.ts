import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const fsStats = vi.hoisted(() => ({
  lstatCalls: 0,
  activeLstats: 0,
  peakConcurrentLstats: 0,
  lstatDelayMs: 0,
  reset() {
    this.lstatCalls = 0;
    this.activeLstats = 0;
    this.peakConcurrentLstats = 0;
    this.lstatDelayMs = 0;
  },
}));

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    lstat: (async (...args: Parameters<typeof actual.lstat>) => {
      fsStats.lstatCalls += 1;
      fsStats.activeLstats += 1;
      if (fsStats.activeLstats > fsStats.peakConcurrentLstats) {
        fsStats.peakConcurrentLstats = fsStats.activeLstats;
      }
      try {
        if (fsStats.lstatDelayMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, fsStats.lstatDelayMs));
        }
        return await actual.lstat(...args);
      } finally {
        fsStats.activeLstats -= 1;
      }
    }) as typeof actual.lstat,
  };
});

import {
  describeCodexLocalHistoryLogs,
  findCodexLocalHistoryCandidates,
} from './localHistory.js';

const roots: string[] = [];

afterEach(async () => {
  fsStats.reset();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe('codex localHistory performance cost contract', () => {
  it('observes candidate paths and describes logs with bounded concurrency while preserving order', async () => {
    const root = await mkdtemp(join(tmpdir(), 'codex-local-history-perf-'));
    roots.push(root);
    const dayDir = join(root, 'sessions', '2026', '12', '08');
    await mkdir(dayDir, { recursive: true });

    const paths: string[] = [];
    const candidates: Array<{ remoteSessionId: string; paths: string[] }> = [];
    for (let i = 0; i < 16; i += 1) {
      const id = `019c17f4-cb9c-7512-b441-80d453fc00${String(i).padStart(2, '0')}`;
      const filePath = join(dayDir, `rollout-2026-12-08T12-00-${String(i).padStart(2, '0')}-${id}.jsonl`);
      await writeFile(
        filePath,
        `${JSON.stringify({ type: 'session_meta', payload: { id } })}\n`,
      );
      paths.push(filePath);
      candidates.push({ remoteSessionId: id, paths: [filePath] });
    }

    const source = { kind: 'codexHome' as const, home: 'user' as const, homePath: root };

    fsStats.reset();
    fsStats.lstatDelayMs = 15;
    const found = await findCodexLocalHistoryCandidates({
      env: {},
      source,
      paths,
    });
    expect(found).toHaveLength(16);
    expect(fsStats.peakConcurrentLstats).toBeGreaterThanOrEqual(3);

    fsStats.reset();
    fsStats.lstatDelayMs = 15;
    const described = await describeCodexLocalHistoryLogs({
      env: {},
      source,
      candidates,
    });
    expect(described).not.toBeNull();
    expect(described!.map((entry) => entry.remoteSessionId)).toEqual(
      candidates.map((c) => c.remoteSessionId),
    );
    expect(described!.every((entry) => entry.exists && entry.sizeBytes! > 0)).toBe(true);
    expect(fsStats.peakConcurrentLstats).toBeGreaterThanOrEqual(3);
  });
});
