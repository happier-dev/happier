import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const rootProbe = vi.hoisted(() => ({
  inFlight: 0,
  peakConcurrent: 0,
  calls: 0,
  delayMs: 0,
  reset() {
    this.inFlight = 0;
    this.peakConcurrent = 0;
    this.calls = 0;
    this.delayMs = 0;
  },
}));

vi.mock('@happier-dev/plugin-sdk/sessions/file-stores', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@happier-dev/plugin-sdk/sessions/file-stores')>();
  return {
    ...actual,
    findNewestSessionFileInDir: async (params: Parameters<typeof actual.findNewestSessionFileInDir>[0]) => {
      rootProbe.calls += 1;
      rootProbe.inFlight += 1;
      if (rootProbe.inFlight > rootProbe.peakConcurrent) {
        rootProbe.peakConcurrent = rootProbe.inFlight;
      }
      try {
        if (rootProbe.delayMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, rootProbe.delayMs));
        }
        return await actual.findNewestSessionFileInDir(params);
      } finally {
        rootProbe.inFlight -= 1;
      }
    },
  };
});

import { resolveOhMyPiSessionFile } from './files.js';
import { pageOhMyPiTranscriptItems } from './transcript.js';

type OhMyPiRawTranscriptItem = Parameters<typeof pageOhMyPiTranscriptItems>[0][number];

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('OhMyPi external sessions W30-K cost contracts', () => {
  it('scans workspace session roots with bounded concurrency while preserving deterministic first-root precedence', async () => {
    const agentDir = await mkdtemp(join(tmpdir(), 'happier-ohmypi-roots-w30k-'));
    roots.push(agentDir);

    const sessionId = 'omp-target-session';
    for (let i = 0; i < 20; i += 1) {
      const wsDir = join(agentDir, 'sessions', `-ws-${String(i).padStart(2, '0')}`);
      await mkdir(wsDir, { recursive: true });
      if (i === 14 || i === 18) {
        const file = join(wsDir, `2026-10-20T10-00-00-000Z_${sessionId}.jsonl`);
        await writeFile(file, `${JSON.stringify({ type: 'session', version: 3, id: sessionId, cwd: `/ws-${i}` })}\n`);
      }
    }

    rootProbe.reset();
    rootProbe.delayMs = 10;

    const resolved = await resolveOhMyPiSessionFile({
      source: { kind: 'ohMyPiAgentDir', agentDir },
      remoteSessionId: sessionId,
      env: {},
    });

    expect(resolved.ok).toBe(true);
    if (!resolved.ok) throw new Error(resolved.reason);
    // Deterministic first-root match (-ws-14 beats -ws-18 in sorted root order).
    expect(resolved.filePath).toContain('-ws-14');
    // Old serial for-loop had peakConcurrent = 1.
    expect(rootProbe.peakConcurrent).toBeGreaterThanOrEqual(3);
    expect(rootProbe.peakConcurrent).toBeLessThanOrEqual(8);
  });

  it('pages backward transcript items in O(N) without Array.prototype.unshift() shifts', () => {
    const items: OhMyPiRawTranscriptItem[] = Array.from({ length: 400 }, (_, idx) => ({
      id: `omp:item:${idx}`,
      localId: `omp:item:${idx}`,
      createdAtMs: 1_700_000_000_000 + idx,
      raw: {
        role: 'user',
        content: { type: 'text', text: `message ${idx}` },
      },
    }));

    const unshiftSpy = vi.spyOn(Array.prototype, 'unshift');
    try {
      const page = pageOhMyPiTranscriptItems(items, { maxItems: 250, maxBytes: 4 * 1024 * 1024 });
      expect(page.items).toHaveLength(250);
      expect(page.items[0]?.id).toBe('omp:item:150');
      expect(page.items.at(-1)?.id).toBe('omp:item:399');
      expect(page.hasMore).toBe(true);
      expect(unshiftSpy).not.toHaveBeenCalled();
    } finally {
      unshiftSpy.mockRestore();
    }
  });
});
