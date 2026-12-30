import { appendFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

const probe = vi.hoisted(() => ({
  opens: 0,
  bytesRead: 0,
  reads: 0,
  activeFiles: 0,
  peakFiles: 0,
  delayRead: false,
  reset() {
    this.opens = 0;
    this.bytesRead = 0;
    this.reads = 0;
    this.activeFiles = 0;
    this.peakFiles = 0;
  },
}));

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    open: async (...args: Parameters<typeof actual.open>) => {
      const target = String(args[0]);
      const handle = await actual.open(...args);
      if (!target.endsWith('.jsonl')) return handle;
      probe.opens += 1;
      probe.activeFiles += 1;
      probe.peakFiles = Math.max(probe.peakFiles, probe.activeFiles);
      const close = handle.close.bind(handle);
      handle.close = async () => {
        try { await close(); } finally { probe.activeFiles -= 1; }
      };
      const origRead = handle.read.bind(handle);
      handle.read = (async (...readArgs: Parameters<typeof origRead>) => {
        if (probe.delayRead) await new Promise<void>((resolve) => setTimeout(resolve, 20));
        const res = await origRead(...readArgs);
        probe.reads += 1;
        probe.bytesRead += res.bytesRead;
        return res;
      }) as typeof handle.read;
      return handle;
    },
  };
});

const { createPiExternalSessionsContribution } = await import('./contribution.js');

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

describe('Pi external sessions performance contracts', () => {
  it('bounds open transcript files while hydrating the whole local history', async () => {
    const agentDir = await mkdtemp(join(tmpdir(), 'happier-pi-perf-history-'));
    roots.add(agentDir);
    const workspace = join(agentDir, 'sessions', '--workspace--');
    await mkdir(workspace, { recursive: true });
    const timestamp = '2026-08-01T10:00:00.000Z';
    const candidates = [];
    for (let i = 0; i < 220; i += 1) {
      const remoteSessionId = `history-${i}`;
      const sessionFile = join(workspace, `${timestamp.replaceAll(':', '-')}_${remoteSessionId}.jsonl`);
      await writeFile(sessionFile, [
        line({ type: 'session', version: 3, id: remoteSessionId, timestamp, cwd: '/workspace' }),
        line({ type: 'message', id: 'first', parentId: null, timestamp, message: { role: 'user', content: `Title ${i}` } }),
      ].join(''));
      candidates.push({ remoteSessionId, updatedAtMs: Date.parse(timestamp), linkData: { sessionFile } });
    }

    const contribution = createPiExternalSessionsContribution({ env: {} });
    probe.reset();
    probe.delayRead = true;
    try {
      const result = await contribution.hydrateCandidates({ ...invocation(), source: { kind: 'piAgentDir', agentDir }, candidates });
      if (!result.ok) throw new Error(result.code);
      expect(result.value.candidates.map((candidate) => candidate.title)).toEqual(candidates.map((_, i) => `Title ${i}`));
      expect(probe.peakFiles).toBeLessThanOrEqual(16);
      expect(probe.activeFiles).toBe(0);
    } finally {
      probe.delayRead = false;
    }
  });

  it('avoids multi-MB backward re-reads on pageTranscript, idle readAfter, and live append readAfter', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-pi-perf-transcript-'));
    roots.add(root);
    const agentDir = join(root, '.pi', 'agent');
    const sessionRoot = join(agentDir, 'sessions', '--workspace--');
    await mkdir(sessionRoot, { recursive: true });

    const sessionId = 'pi-perf-2mb';
    const sessionFile = join(sessionRoot, `2026-08-01T10-00-00-000Z_${sessionId}.jsonl`);
    const base = Date.UTC(2026, 7, 1, 10, 0, 0);
    const lines: string[] = [
      line({ type: 'session', version: 3, id: sessionId, timestamp: new Date(base).toISOString(), cwd: '/workspace' }),
    ];
    const pad = 'p'.repeat(900);
    const totalEntries = 2_000;
    for (let i = 0; i < totalEntries; i += 1) {
      const id = `e-${i}`;
      const parentId = i === 0 ? null : `e-${i - 1}`;
      lines.push(line({
        type: 'message',
        id,
        parentId,
        timestamp: new Date(base + (i + 1) * 1_000).toISOString(),
        message: { role: i % 2 === 0 ? 'user' : 'assistant', content: `msg-${i} ${pad}` },
      }));
    }
    const content = lines.join('');
    expect(Buffer.byteLength(content, 'utf8')).toBeGreaterThan(1_800_000);
    await writeFile(sessionFile, content, 'utf8');

    const contribution = createPiExternalSessionsContribution({ env: { PI_CODING_AGENT_DIR: agentDir } });
    const source = { kind: 'piAgentDir' as const, agentDir, sessionFile };

    // 1. Initial pageTranscript
    probe.reset();
    const t0 = performance.now();
    const initial = await contribution.pageTranscript({
      ...invocation(),
      source,
      remoteSessionId: sessionId,
      direction: 'older',
      maxItems: 20,
    });
    const pageMs = performance.now() - t0;
    const pageMetrics = { opens: probe.opens, bytesRead: probe.bytesRead, reads: probe.reads, ms: Math.round(pageMs * 100) / 100 };
    console.log('[PERF][pi][pageTranscript-2MB]', JSON.stringify(pageMetrics));
    expect(initial.ok).toBe(true);
    if (!initial.ok || !initial.value.tailCursor) throw new Error('Expected initial page with tailCursor');
    expect(initial.value.items).toHaveLength(20);

    // 2. Idle readAfterTranscript poll
    probe.reset();
    const t1 = performance.now();
    const idle = await contribution.readAfterTranscript({
      ...invocation(),
      source,
      remoteSessionId: sessionId,
      cursor: initial.value.tailCursor,
      maxItems: 20,
    });
    const idleMs = performance.now() - t1;
    const idleMetrics = { opens: probe.opens, bytesRead: probe.bytesRead, reads: probe.reads, ms: Math.round(idleMs * 100) / 100 };
    console.log('[PERF][pi][readAfter-idle-2MB]', JSON.stringify(idleMetrics));
    expect(idle).toEqual({ ok: true, value: { outcome: 'already_current' } });

    // 3. Live append readAfterTranscript (+1 entry)
    await appendFile(sessionFile, line({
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
      maxItems: 20,
    });
    const appendMs = performance.now() - t2;
    const appendMetrics = { opens: probe.opens, bytesRead: probe.bytesRead, reads: probe.reads, ms: Math.round(appendMs * 100) / 100 };
    console.log('[PERF][pi][readAfter-append-2MB]', JSON.stringify(appendMetrics));
    expect(after.ok).toBe(true);
    if (!after.ok || after.value.outcome !== 'advanced') throw new Error(`Expected advanced, got ${JSON.stringify(after)}`);
    expect(after.value.items).toHaveLength(1);

    // Cost contracts: bounded reads (tens of KB instead of 2-4 MB!)
    expect(pageMetrics.bytesRead).toBeLessThanOrEqual(96 * 1024);
    expect(pageMetrics.opens).toBeLessThanOrEqual(2);
    expect(idleMetrics.bytesRead).toBeLessThanOrEqual(16 * 1024);
    expect(appendMetrics.bytesRead).toBeLessThanOrEqual(80 * 1024);
  });

  it('bounds bytes read and FD opens during Browse listCandidates over multi-workspace sessions', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-pi-perf-browse-'));
    roots.add(root);
    const agentDir = join(root, '.pi', 'agent');
    const workspaces = 5;
    const filesPerWs = 6;
    const totalFiles = workspaces * filesPerWs;
    const base = Date.UTC(2026, 7, 1, 10, 0, 0);
    const filler = Array.from({ length: 180 }, (_, idx) => line({
      type: 'message',
      id: `m-${idx}`,
      parentId: idx === 0 ? 'u-0' : `m-${idx - 1}`,
      timestamp: new Date(base + idx * 1_000).toISOString(),
      message: { role: 'assistant', content: 'x'.repeat(1_000) },
    })).join('');

    let idx = 0;
    for (let w = 0; w < workspaces; w += 1) {
      const wsDir = join(agentDir, 'sessions', `--ws-${w}--`);
      await mkdir(wsDir, { recursive: true });
      for (let f = 0; f < filesPerWs; f += 1) {
        const id = `pi-browse-${String(idx).padStart(3, '0')}`;
        const createdAt = new Date(base + idx * 1_000).toISOString();
        const lastAt = new Date(base + 10_000_000 + (totalFiles - idx) * 60_000).toISOString();
        const body = [
          line({ type: 'session', version: 3, id, timestamp: createdAt, cwd: `/ws-${w}` }),
          line({ type: 'message', id: 'u-0', parentId: null, timestamp: createdAt, message: { role: 'user', content: `Prompt ${id}` } }),
          filler,
          line({ type: 'session_info', id: 'info-last', parentId: 'm-179', timestamp: lastAt, name: `Title ${idx}` }),
        ].join('');
        await writeFile(join(wsDir, `${createdAt.replaceAll(':', '-')}_${id}.jsonl`), body, 'utf8');
        idx += 1;
      }
    }

    const contribution = createPiExternalSessionsContribution({ env: { PI_CODING_AGENT_DIR: agentDir } });
    probe.reset();
    const t0 = performance.now();
    const listed = await contribution.listCandidates({
      ...invocation(256 * 1024),
      source: { kind: 'piAgentDir' },
      maxItems: 10,
    });
    const browseMs = performance.now() - t0;
    const browseMetrics = { opens: probe.opens, bytesRead: probe.bytesRead, reads: probe.reads, ms: Math.round(browseMs * 100) / 100 };
    console.log('[PERF][pi][listCandidates-browse-30x200KB]', JSON.stringify(browseMetrics));

    expect(listed.ok).toBe(true);
    if (!listed.ok) throw new Error('Expected ok');
    expect(listed.value.candidates).toHaveLength(10);
    expect(listed.value.candidates[0]?.remoteSessionId).toBe('pi-browse-000');
    expect(listed.value.candidates[0]?.title).toBe('Title 0');

    // Cost contracts:
    // 1 open per file for activity (30) + 1 open per served row (10) = 40 opens (down from 30 + 3*10 = 60)
    // Bytes read: ~30 * 8KB + 10 * 128KB (~1.5 MB) instead of 30 * 64KB + 10 * 400KB (~6 MB)!
    expect(browseMetrics.opens).toBeLessThanOrEqual(totalFiles + 10);
    expect(browseMetrics.bytesRead).toBeLessThanOrEqual(2 * 1024 * 1024);
  });
});
