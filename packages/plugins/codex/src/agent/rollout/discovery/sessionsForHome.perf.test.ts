import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const fsStats = vi.hoisted(() => ({
  openCalls: 0,
  activeOpens: 0,
  peakConcurrentOpens: 0,
  openDelayMs: 0,
  reset() {
    this.openCalls = 0;
    this.activeOpens = 0;
    this.peakConcurrentOpens = 0;
    this.openDelayMs = 0;
  },
}));

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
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
  };
});

import {
  collectCodexRootSessionRolloutFiles,
  collectCodexSessionRolloutFiles,
} from './sessionsForHome.js';

const roots: string[] = [];

afterEach(async () => {
  fsStats.reset();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

function buildUuidV7(ms: number, suffixHex: string): string {
  const hexMs = ms.toString(16).padStart(12, '0');
  const s = suffixHex.padStart(15, '0').slice(0, 15);
  return `${hexMs.slice(0, 8)}-${hexMs.slice(8, 12)}-7${s.slice(0, 3)}-8${s.slice(3, 6)}-${s.slice(6, 18)}`;
}

describe('codex sessionsForHome rollout membership performance cost contract', () => {
  it('inspects targeted flat-dir rollout files with bounded concurrency', async () => {
    const root = await mkdtemp(join(tmpdir(), 'codex-sessions-flat-perf-'));
    roots.push(root);
    const now = new Date();
    const y = String(now.getUTCFullYear());
    const m = String(now.getUTCMonth() + 1).padStart(2, '0');
    const d = String(now.getUTCDate()).padStart(2, '0');
    const dayDir = join(root, 'sessions', y, m, d);
    await mkdir(dayDir, { recursive: true });

    const targetId = buildUuidV7(now.getTime(), 'abc123456789012');
    for (let i = 0; i < 16; i += 1) {
      const otherId = buildUuidV7(now.getTime() - 1000, `${i.toString(16).padStart(15, '0')}`);
      await writeFile(
        join(dayDir, `rollout-${y}-${m}-${d}T12-00-${String(i).padStart(2, '0')}-${otherId}.jsonl`),
        `${JSON.stringify({ type: 'session_meta', payload: { id: otherId, session_id: i === 15 ? targetId : otherId } })}\n`,
      );
    }
    const targetFile = join(dayDir, `rollout-${y}-${m}-${d}T12-00-20-${targetId}.jsonl`);
    await writeFile(
      targetFile,
      `${JSON.stringify({ type: 'session_meta', payload: { id: targetId } })}\n`,
    );

    fsStats.reset();
    fsStats.openDelayMs = 15;
    const matches = await collectCodexRootSessionRolloutFiles({
      codexHome: root,
      remoteSessionId: targetId,
    });

    expect(matches.map((f) => f.filePath)).toContain(targetFile);
    expect(matches).toHaveLength(2);
    expect(fsStats.peakConcurrentOpens).toBeGreaterThanOrEqual(3);
  });

  it('walks fallback session rollouts with bounded concurrency when remoteSessionId is non-UUIDv7', async () => {
    const root = await mkdtemp(join(tmpdir(), 'codex-sessions-walk-perf-'));
    roots.push(root);
    const dayDir = join(root, 'sessions', '2026', '01', '15');
    await mkdir(dayDir, { recursive: true });

    const targetId = 'legacy-session-id-999';
    for (let i = 0; i < 16; i += 1) {
      await writeFile(
        join(dayDir, `rollout-2026-01-15T10-00-${String(i).padStart(2, '0')}-unrelated-${i}.jsonl`),
        `${JSON.stringify({ type: 'session_meta', payload: { id: i === 12 ? targetId : `other-${i}` } })}\n`,
      );
    }

    fsStats.reset();
    fsStats.openDelayMs = 15;
    const matches = await collectCodexSessionRolloutFiles({
      codexHome: root,
      remoteSessionId: targetId,
    });

    expect(matches).toHaveLength(1);
    expect(matches[0]!.filePath).toContain('unrelated-12.jsonl');
    expect(fsStats.peakConcurrentOpens).toBeGreaterThanOrEqual(3);
  });
});
