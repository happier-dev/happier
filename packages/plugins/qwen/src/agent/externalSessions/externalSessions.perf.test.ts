import * as nodeCrypto from 'node:crypto';
import { appendFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import * as nodeFsPromises from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentExternalSessionsInvocation } from '@happier-dev/plugin-sdk/sessions/external';

import { createQwenExternalSessionsContribution } from './contribution.js';

const counters = {
  opens: 0,
  bytesRead: 0,
  hashes: 0,
  opendirs: 0,
  readdirs: 0,
  realpaths: 0,
};

function resetCounters() {
  counters.opens = 0;
  counters.bytesRead = 0;
  counters.hashes = 0;
  counters.opendirs = 0;
  counters.readdirs = 0;
  counters.realpaths = 0;
}

vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    open: vi.fn(async (...args: Parameters<typeof actual.open>) => {
      counters.opens += 1;
      const handle = await actual.open(...args);
      const origRead = handle.read.bind(handle);
      handle.read = (async (...readArgs: Parameters<typeof handle.read>) => {
        const res = await (origRead as (...a: unknown[]) => Promise<{ bytesRead: number; buffer: unknown }>)(...readArgs);
        counters.bytesRead += res.bytesRead;
        return res;
      }) as typeof handle.read;
      return handle;
    }),
    opendir: vi.fn(async (...args: Parameters<typeof actual.opendir>) => {
      counters.opendirs += 1;
      return actual.opendir(...args);
    }),
    readdir: vi.fn(async (...args: Parameters<typeof actual.readdir>) => {
      counters.readdirs += 1;
      return actual.readdir(...args);
    }),
    realpath: vi.fn(async (...args: Parameters<typeof actual.realpath>) => {
      counters.realpaths += 1;
      return actual.realpath(...args);
    }),
  };
});

vi.mock('node:crypto', async importOriginal => {
  const actual = await importOriginal<typeof import('node:crypto')>();
  return {
    ...actual,
    createHash: vi.fn((...args: Parameters<typeof actual.createHash>) => {
      counters.hashes += 1;
      return actual.createHash(...args);
    }),
  };
});

const roots: string[] = [];
afterEach(async () => {
  vi.clearAllMocks();
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});

function qwenRecord(sessionId: string, uuid: string, parentUuid: string | null, type: 'user' | 'assistant', text: string, withToolCall = false) {
  const parts: unknown[] = [{ text }];
  if (withToolCall) {
    parts.push({ functionCall: { id: `call-${uuid}`, name: 'read_file', args: { path: '/repo/file.ts' } } });
  }
  return JSON.stringify({
    uuid,
    parentUuid,
    sessionId,
    timestamp: '2026-10-20T10:00:00.000Z',
    type,
    cwd: '/repo',
    version: '0.25.3',
    message: { role: type === 'user' ? 'user' : 'model', parts },
  }) + '\n';
}

describe('Qwen external sessions performance cost contracts', () => {
  it('eliminates per-item digestItems O(P*N) hashing, skips store walk on cursor-backed reads, and runs O(1) idle / O(delta) append', async () => {
    void nodeCrypto;
    void nodeFsPromises;
    const root = await mkdtemp(join(tmpdir(), 'happier-qwen-perf-'));
    roots.push(root);

    // Create 30 sibling sessions in separate projects to detect full-store walks
    for (let p = 0; p < 30; p++) {
      const chatsDir = join(root, 'projects', `proj-${String(p).padStart(2, '0')}`, 'chats');
      await mkdir(chatsDir, { recursive: true });
      const sid = `other-session-${String(p).padStart(2, '0')}`;
      await writeFile(join(chatsDir, `${sid}.jsonl`), qwenRecord(sid, 'u0', null, 'user', `hello ${p}`));
    }

    // Create target large session (~1,200 records, ~400KB+ with 150 tool calls)
    const targetSessionId = 'target-large-session';
    const targetChatsDir = join(root, 'projects', 'proj-target', 'chats');
    await mkdir(targetChatsDir, { recursive: true });
    const targetFile = join(targetChatsDir, `${targetSessionId}.jsonl`);

    const lines: string[] = [];
    let prev: string | null = null;
    for (let i = 0; i < 1_200; i++) {
      const uuid = `rec-${i}`;
      const type = i % 2 === 0 ? 'user' : 'assistant';
      const withTool = type === 'assistant' && i % 4 === 1;
      lines.push(qwenRecord(targetSessionId, uuid, prev, type, `message body ${i} ${'q'.repeat(220)}`, withTool));
      prev = uuid;
    }
    const content = lines.join('');
    await writeFile(targetFile, content);
    const fileSize = Buffer.byteLength(content);
    expect(fileSize).toBeGreaterThan(400_000);

    const contribution = createQwenExternalSessionsContribution();
    const request = {
      source: { kind: 'qwenRuntimeDir', runtimeDir: root },
      signal: new AbortController().signal,
      maxItems: 100,
      maxSerializedBytes: 1_048_576,
      exec: {} as AgentExternalSessionsInvocation['exec'],
      ripgrep: { run: async () => ({ exitCode: 0, stdout: `${targetFile}\0`, stderr: '' }) },
    };

    // 1. Initial page of 100 items (previously called digestItems 200+ times!)
    resetCounters();
    const tOpen = performance.now();
    const page1 = await contribution.pageTranscript({ ...request, remoteSessionId: targetSessionId, direction: 'older', maxItems: 100 });
    const openMs = performance.now() - tOpen;
    const openMetrics = { ...counters, wallMs: Number(openMs.toFixed(2)) };
    console.log('[perf:qwen:open]', JSON.stringify({ fileSize, ...openMetrics }));

    expect(page1.ok).toBe(true);
    if (!page1.ok || !page1.value.nextCursor || !page1.value.tailCursor) throw new Error('expected ok page');
    expect(page1.value.items).toHaveLength(100);

    // 2. Cursor-backed older page (must skip listQwenFiles store walk!)
    resetCounters();
    const tPage2 = performance.now();
    const page2 = await contribution.pageTranscript({ ...request, remoteSessionId: targetSessionId, direction: 'older', maxItems: 50, cursor: page1.value.nextCursor });
    const page2Ms = performance.now() - tPage2;
    const page2Metrics = { ...counters, wallMs: Number(page2Ms.toFixed(2)) };
    console.log('[perf:qwen:page2]', JSON.stringify(page2Metrics));
    expect(page2.ok).toBe(true);
    if (!page2.ok) throw new Error(page2.code);
    expect(page2.value.items).toHaveLength(50);

    // 3. Idle readAfterTranscript (0 store walk, 0 bytes read, 0 hashes!)
    resetCounters();
    const tIdle = performance.now();
    const idle = await contribution.readAfterTranscript({ ...request, remoteSessionId: targetSessionId, cursor: page1.value.tailCursor, maxItems: 50 });
    const idleMs = performance.now() - tIdle;
    const idleMetrics = { ...counters, wallMs: Number(idleMs.toFixed(2)) };
    console.log('[perf:qwen:idle]', JSON.stringify(idleMetrics));
    expect(idle).toMatchObject({ ok: true, value: { outcome: 'already_current' } });

    // 4. Active append readAfterTranscript (append 1 record chaining cleanly off leafUuid)
    await appendFile(targetFile, qwenRecord(targetSessionId, 'rec-1200', prev, 'user', 'appended clean message'));
    resetCounters();
    const tAppend = performance.now();
    const after = await contribution.readAfterTranscript({ ...request, remoteSessionId: targetSessionId, cursor: page1.value.tailCursor, maxItems: 50 });
    const appendMs = performance.now() - tAppend;
    const appendMetrics = { ...counters, wallMs: Number(appendMs.toFixed(2)) };
    console.log('[perf:qwen:append]', JSON.stringify(appendMetrics));

    expect(after).toMatchObject({ ok: true, value: { outcome: 'advanced', items: [{ id: 'rec-1200' }], hasMore: false } });

    // 5. Metadata listCandidates across all 31 sessions (parallelized + hoisted realpath per dir)
    resetCounters();
    const tList = performance.now();
    const listed = await contribution.listCandidates({ ...request, searchTarget: 'metadata', maxItems: 50 });
    const listMs = performance.now() - tList;
    const listMetrics = { ...counters, wallMs: Number(listMs.toFixed(2)) };
    console.log('[perf:qwen:list]', JSON.stringify(listMetrics));

    expect(listed.ok).toBe(true);
    if (!listed.ok) throw new Error(listed.code);
    expect(listed.value.candidates).toHaveLength(31);

    // Cost contracts:
    // Open page of 100 items must NOT run 200x digestItems SHA-256!
    expect(openMetrics.hashes).toBeLessThanOrEqual(4);

    // Cursor-backed page2 must skip full store walk (0 opendir/readdir) and <= 4 hashes!
    expect(page2Metrics.opendirs + page2Metrics.readdirs).toBe(0);
    expect(page2Metrics.hashes).toBeLessThanOrEqual(4);

    // Idle readAfterTranscript: 0 dir walks, 0 opens, 0 bytes read, 0 hashes!
    expect(idleMetrics.opendirs + idleMetrics.readdirs).toBe(0);
    expect(idleMetrics.opens).toBe(0);
    expect(idleMetrics.bytesRead).toBe(0);
    expect(idleMetrics.hashes).toBe(0);

    // Active append readAfterTranscript: 0 dir walks, <= 2 opens, <= 48KB bytes read (NOT 400KB+!), <= 4 hashes!
    expect(appendMetrics.opendirs + appendMetrics.readdirs).toBe(0);
    expect(appendMetrics.opens).toBeLessThanOrEqual(2);
    expect(appendMetrics.bytesRead).toBeLessThan(48_000);
    expect(appendMetrics.hashes).toBeLessThanOrEqual(4);
  });
});
