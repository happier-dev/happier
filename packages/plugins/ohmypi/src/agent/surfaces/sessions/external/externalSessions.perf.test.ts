import { appendFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

const probe = vi.hoisted(() => ({
  opens: 0,
  bytesRead: 0,
  reads: 0,
  readdirs: 0,
  reset() {
    this.opens = 0;
    this.bytesRead = 0;
    this.reads = 0;
    this.readdirs = 0;
  },
}));

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    readdir: (async (...args: Parameters<typeof actual.readdir>) => {
      probe.readdirs += 1;
      return await (actual.readdir as (...a: unknown[]) => Promise<unknown>)(...args);
    }) as typeof actual.readdir,
    open: async (...args: Parameters<typeof actual.open>) => {
      const target = String(args[0]);
      const handle = await actual.open(...args);
      if (!target.endsWith('.jsonl')) return handle;
      probe.opens += 1;
      const origRead = handle.read.bind(handle);
      handle.read = (async (...readArgs: Parameters<typeof origRead>) => {
        const res = await origRead(...readArgs);
        probe.reads += 1;
        probe.bytesRead += res.bytesRead;
        return res;
      }) as typeof handle.read;
      return handle;
    },
  };
});

const { createOhMyPiExternalSessionsContribution } = await import('./contribution.js');

const roots = new Set<string>();
afterEach(async () => {
  await Promise.all([...roots].map(async (root) => await rm(root, { recursive: true, force: true })));
  roots.clear();
});

function line(value: unknown): string {
  return `${JSON.stringify(value)}\n`;
}

function invocation(maxSerializedBytes = 4 * 1024 * 1024) {
  return {
    signal: new AbortController().signal,
    deadlineAtMs: Date.now() + 60_000,
    maxSerializedBytes,
  };
}

describe('OhMyPi external sessions performance contracts', () => {
  it('avoids workspace scans and 320KB scanJsonlSessionFile on pageTranscript and readAfterTranscript', async () => {
    const agentDir = await mkdtemp(join(tmpdir(), 'happier-ohmypi-perf-transcript-'));
    roots.add(agentDir);
    for (let w = 0; w < 20; w += 1) {
      await mkdir(join(agentDir, 'sessions', `-ws-${w}`), { recursive: true });
    }
    const targetDir = join(agentDir, 'sessions', '-ws-10');
    const sessionId = 'omp-perf-session';
    const sessionFilePath = join(targetDir, `2026-08-01T10-00-00-000Z_${sessionId}.jsonl`);
    const base = Date.UTC(2026, 7, 1, 10, 0, 0);
    const pad = 'm'.repeat(900);
    const totalEntries = 1_500;
    const lines = [
      line({ type: 'session', version: 3, id: sessionId, timestamp: new Date(base).toISOString(), cwd: '/ws-10' }),
    ];
    for (let i = 0; i < totalEntries; i += 1) {
      lines.push(line({
        type: 'message',
        id: `e-${i}`,
        parentId: i === 0 ? null : `e-${i - 1}`,
        timestamp: new Date(base + (i + 1) * 1_000).toISOString(),
        message: { role: i % 2 === 0 ? 'user' : 'assistant', content: `msg-${i} ${pad}` },
      }));
    }
    const content = lines.join('');
    expect(Buffer.byteLength(content, 'utf8')).toBeGreaterThan(1_400_000);
    await writeFile(sessionFilePath, content, 'utf8');

    const contribution = createOhMyPiExternalSessionsContribution({ env: {} });
    const source = { kind: 'ohMyPiAgentDir' as const, agentDir, sessionFilePath };

    // 1. Initial pageTranscript (maxItems: 10)
    probe.reset();
    const t0 = performance.now();
    const initial = await contribution.pageTranscript({
      ...invocation(),
      source,
      remoteSessionId: sessionId,
      direction: 'older',
      maxItems: 10,
    });
    const pageMs = performance.now() - t0;
    const pageMetrics = { opens: probe.opens, bytesRead: probe.bytesRead, readdirs: probe.readdirs, ms: Math.round(pageMs * 100) / 100 };
    console.log('[PERF][ohmypi][pageTranscript-1.5MB]', JSON.stringify(pageMetrics));
    expect(initial.ok).toBe(true);
    if (!initial.ok || !initial.value.tailCursor) throw new Error('Expected initial page with tailCursor');
    expect(initial.value.items).toHaveLength(10);

    // 2. Idle readAfterTranscript
    probe.reset();
    const t1 = performance.now();
    const idle = await contribution.readAfterTranscript({
      ...invocation(),
      source,
      remoteSessionId: sessionId,
      cursor: initial.value.tailCursor,
      maxItems: 10,
    });
    const idleMs = performance.now() - t1;
    const idleMetrics = { opens: probe.opens, bytesRead: probe.bytesRead, readdirs: probe.readdirs, ms: Math.round(idleMs * 100) / 100 };
    console.log('[PERF][ohmypi][readAfter-idle-1.5MB]', JSON.stringify(idleMetrics));
    expect(idle).toEqual({ ok: true, value: { outcome: 'already_current' } });

    // 3. Live append readAfterTranscript (+1 entry)
    await appendFile(sessionFilePath, line({
      type: 'message',
      id: `e-${totalEntries}`,
      parentId: `e-${totalEntries - 1}`,
      timestamp: new Date(base + (totalEntries + 1) * 1_000).toISOString(),
      message: { role: 'user', content: 'live appended message' },
    }), 'utf8');

    probe.reset();
    const t2 = performance.now();
    const after = await contribution.readAfterTranscript({
      ...invocation(),
      source,
      remoteSessionId: sessionId,
      cursor: initial.value.tailCursor,
      maxItems: 10,
    });
    const appendMs = performance.now() - t2;
    const appendMetrics = { opens: probe.opens, bytesRead: probe.bytesRead, readdirs: probe.readdirs, ms: Math.round(appendMs * 100) / 100 };
    console.log('[PERF][ohmypi][readAfter-append-1.5MB]', JSON.stringify(appendMetrics));
    expect(after.ok).toBe(true);
    if (!after.ok || after.value.outcome !== 'advanced') throw new Error(`Expected advanced, got ${JSON.stringify(after)}`);
    expect(after.value.items).toHaveLength(1);

    // Cost contracts:
    expect(pageMetrics.readdirs).toBe(0);
    expect(pageMetrics.bytesRead).toBeLessThanOrEqual(80 * 1024);
    expect(idleMetrics.readdirs).toBe(0);
    expect(idleMetrics.bytesRead).toBeLessThanOrEqual(8 * 1024);
    expect(appendMetrics.readdirs).toBe(0);
    expect(appendMetrics.bytesRead).toBeLessThanOrEqual(16 * 1024);
  });

  it('reads 8KB tails instead of 256KB per file during Browse listCandidates', async () => {
    const agentDir = await mkdtemp(join(tmpdir(), 'happier-ohmypi-perf-browse-'));
    roots.add(agentDir);
    const workspaces = 4;
    const filesPerWs = 8;
    const totalFiles = workspaces * filesPerWs;
    const base = Date.UTC(2026, 7, 1, 10, 0, 0);
    const filler = Array.from({ length: 280 }, (_, idx) => line({
      type: 'message',
      id: `m-${idx}`,
      parentId: idx === 0 ? 'u-0' : `m-${idx - 1}`,
      timestamp: new Date(base + idx * 1_000).toISOString(),
      message: { role: 'assistant', content: 'y'.repeat(1_000) },
    })).join('');

    let idx = 0;
    for (let w = 0; w < workspaces; w += 1) {
      const wsDir = join(agentDir, 'sessions', `-ws-${w}`);
      await mkdir(wsDir, { recursive: true });
      for (let f = 0; f < filesPerWs; f += 1) {
        const id = `omp-browse-${String(idx).padStart(3, '0')}`;
        const createdAt = new Date(base + idx * 1_000).toISOString();
        const lastAt = new Date(base + 10_000_000 + (totalFiles - idx) * 60_000).toISOString();
        const body = [
          line({ type: 'session', version: 3, id, timestamp: createdAt, cwd: `/ws-${w}` }),
          line({ type: 'message', id: 'u-0', parentId: null, timestamp: createdAt, message: { role: 'user', content: `Prompt ${id}` } }),
          filler,
          line({ type: 'session_info', id: 'info-last', parentId: 'm-279', timestamp: lastAt, name: `Title ${idx}` }),
        ].join('');
        await writeFile(join(wsDir, `${createdAt.replaceAll(':', '-')}_${id}.jsonl`), body, 'utf8');
        idx += 1;
      }
    }

    const contribution = createOhMyPiExternalSessionsContribution({ env: {} });
    probe.reset();
    const t0 = performance.now();
    const listed = await contribution.listCandidates({
      ...invocation(256 * 1024),
      source: { kind: 'ohMyPiAgentDir', agentDir },
      maxItems: 5,
    });
    const browseMs = performance.now() - t0;
    const browseMetrics = { opens: probe.opens, bytesRead: probe.bytesRead, reads: probe.reads, ms: Math.round(browseMs * 100) / 100 };
    console.log('[PERF][ohmypi][listCandidates-browse-32x300KB]', JSON.stringify(browseMetrics));

    expect(listed.ok).toBe(true);
    if (!listed.ok) throw new Error('Expected ok');
    expect(listed.value.candidates).toHaveLength(5);
    expect(listed.value.candidates[0]?.remoteSessionId).toBe('omp-browse-000');
    expect(listed.value.candidates[0]?.title).toBe('Title 0');

    // 32 files * 8KB (~256KB) + 5 served * <= 320KB (~1.6MB) <= 2.2 MB (down from 32 * 256KB + 5 * 320KB = 9.8 MB!)
    expect(browseMetrics.bytesRead).toBeLessThanOrEqual(2.5 * 1024 * 1024);
  });
});
