import * as nodeCrypto from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentExternalSessionsInvocation } from '@happier-dev/plugin-sdk/sessions/external';

const metrics = vi.hoisted(() => ({
  hashes: 0,
  decodeCalls: 0,
  inFlightOpens: 0,
  peakConcurrentOpens: 0,
  delayOpenMs: 0,
  reset() {
    this.hashes = 0;
    this.decodeCalls = 0;
    this.inFlightOpens = 0;
    this.peakConcurrentOpens = 0;
    this.delayOpenMs = 0;
  },
}));

vi.mock('node:crypto', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:crypto')>();
  return {
    ...actual,
    createHash: vi.fn((...args: Parameters<typeof actual.createHash>) => {
      metrics.hashes += 1;
      return actual.createHash(...args);
    }),
  };
});

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    open: vi.fn(async (...args: Parameters<typeof actual.open>) => {
      metrics.inFlightOpens += 1;
      if (metrics.inFlightOpens > metrics.peakConcurrentOpens) {
        metrics.peakConcurrentOpens = metrics.inFlightOpens;
      }
      try {
        if (metrics.delayOpenMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, metrics.delayOpenMs));
        }
        return await actual.open(...args);
      } finally {
        metrics.inFlightOpens -= 1;
      }
    }),
  };
});

vi.mock('@happier-dev/plugin-sdk/sessions/file-stores', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@happier-dev/plugin-sdk/sessions/file-stores')>();
  return {
    ...actual,
    searchExternalSessionContent: async (params: Parameters<typeof actual.searchExternalSessionContent>[0]) => {
      const wrappedDecode: typeof params.decode = async (matchText, cursor) => {
        metrics.decodeCalls += 1;
        return params.decode(matchText, cursor);
      };
      return actual.searchExternalSessionContent({ ...params, decode: wrappedDecode });
    },
  };
});

import { createQwenExternalSessionsContribution } from './contribution.js';

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

function qwenRecord(sessionId: string, uuid: string, parentUuid: string | null, type: 'user' | 'assistant', text: string) {
  return JSON.stringify({
    uuid,
    parentUuid,
    sessionId,
    timestamp: '2026-10-20T10:00:00.000Z',
    type,
    cwd: '/repo',
    version: '0.25.3',
    message: { role: type === 'user' ? 'user' : 'model', parts: [{ text }] },
  }) + '\n';
}

function baseInvocation(maxSerializedBytes = 2 * 1024 * 1024): AgentExternalSessionsInvocation {
  return {
    signal: new AbortController().signal,
    deadlineAtMs: Date.now() + 60_000,
    maxSerializedBytes,
  };
}

describe('Qwen external sessions W30-K cost contracts', () => {
  it('batches content-search decode pages, skips full-transcript digestItems on non-yielding files, and prefetches files concurrently', async () => {
    void nodeCrypto;
    const root = await mkdtemp(join(tmpdir(), 'happier-qwen-w30k-'));
    roots.push(root);

    // 16 non-matching sessions + 1 matching session with 600 items
    const chatsDir = join(root, 'projects', 'proj-a', 'chats');
    await mkdir(chatsDir, { recursive: true });
    for (let s = 0; s < 16; s += 1) {
      const sid = `sess-${String(s).padStart(2, '0')}`;
      const lines = [
        qwenRecord(sid, 'u0', null, 'user', `ordinary conversation ${s}`),
        qwenRecord(sid, 'a1', 'u0', 'assistant', `ordinary reply ${s}`),
      ];
      await writeFile(join(chatsDir, `${sid}.jsonl`), lines.join(''));
    }

    const matchSid = 'sess-99-match';
    const matchLines: string[] = [];
    let prev: string | null = null;
    for (let i = 0; i < 600; i += 1) {
      const uuid = `m-${i}`;
      const body = i === 12 ? 'needle-alpha-42 earliest occurrence'
        : i === 500 ? 'needle-alpha-42 later occurrence'
        : `filler message ${i}`;
      matchLines.push(qwenRecord(matchSid, uuid, prev, i % 2 === 0 ? 'user' : 'assistant', body));
      prev = uuid;
    }
    await writeFile(join(chatsDir, `${matchSid}.jsonl`), matchLines.join(''));

    const contribution = createQwenExternalSessionsContribution({ env: {} });
    metrics.reset();
    metrics.delayOpenMs = 8;

    const listed = await contribution.listCandidates({
      ...baseInvocation(),
      source: { kind: 'qwenRuntimeDir', runtimeDir: root },
      searchTerm: 'needle-alpha-42',
      searchTarget: 'content',
      maxItems: 20,
    });

    expect(listed.ok).toBe(true);
    if (!listed.ok) throw new Error(listed.message);
    expect(listed.value.candidates).toHaveLength(1);
    expect(listed.value.candidates[0]?.remoteSessionId).toBe(matchSid);
    // Earliest match at index 12 must still win over later match at index 500.
    expect(listed.value.candidates[0]?.match?.messageIndex).toBe(12);
    expect(listed.value.candidates[0]?.match?.snippet).toContain('needle-alpha-42 earliest occurrence');

    // Old code: 34 hashes (17 tailWitness + 17 full-transcript digestItems), 633 decode calls, peakConcurrentOpens=1.
    // New code: 17 hashes (17 tailWitness + 0 digestItems), 41 decode calls (601 -> 9 on the 600-item session), peakConcurrentOpens >= 3.
    expect(metrics.hashes).toBe(17);
    expect(metrics.decodeCalls).toBeLessThanOrEqual(45);
    expect(metrics.peakConcurrentOpens).toBeGreaterThanOrEqual(3);
  });

  it('trims byte-budgeted older pages without O(N²) Array.prototype.shift() calls', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-qwen-trim-w30k-'));
    roots.push(root);
    const chatsDir = join(root, 'projects', 'proj-b', 'chats');
    await mkdir(chatsDir, { recursive: true });
    const sid = 'sess-trim';
    const lines: string[] = [];
    let prev: string | null = null;
    for (let i = 0; i < 60; i += 1) {
      const uuid = `t-${i}`;
      lines.push(qwenRecord(sid, uuid, prev, i % 2 === 0 ? 'user' : 'assistant', `item-${i} ${'a'.repeat(180)}`));
      prev = uuid;
    }
    await writeFile(join(chatsDir, `${sid}.jsonl`), lines.join(''));

    const contribution = createQwenExternalSessionsContribution({ env: {} });
    // First page gets a real cursor with full tail metadata, then a tight older page triggers trim when cursors grow.
    const first = await contribution.pageTranscript({
      ...baseInvocation(64_000),
      source: { kind: 'qwenRuntimeDir', runtimeDir: root },
      remoteSessionId: sid,
      direction: 'older',
      maxItems: 5,
    });
    expect(first.ok).toBe(true);
    if (!first.ok) throw new Error(`${first.code}: ${first.message}`);

    const origShift = Array.prototype.shift;
    let transcriptItemShiftCalls = 0;
    Array.prototype.shift = function (...args: unknown[]) {
      if (Array.isArray(this) && this.length > 0 && typeof this[0] === 'object' && this[0] !== null && 'raw' in this[0]) {
        transcriptItemShiftCalls += 1;
      }
      return origShift.apply(this, args as []);
    };
    try {
      const res = await contribution.pageTranscript({
        ...baseInvocation(6_000),
        source: { kind: 'qwenRuntimeDir', runtimeDir: root },
        remoteSessionId: sid,
        direction: 'older',
        cursor: first.value.nextCursor!,
        maxItems: 50,
      });
      if (!res.ok) throw new Error(`${res.code}: ${res.message}`);
      expect(res.value.items.length).toBeGreaterThanOrEqual(1);
      expect(res.value.hasMore).toBe(true);
      expect(transcriptItemShiftCalls).toBe(0);
    } finally {
      Array.prototype.shift = origShift;
    }
  });
});
