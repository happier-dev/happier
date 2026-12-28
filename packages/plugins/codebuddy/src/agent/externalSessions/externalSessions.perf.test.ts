import * as nodeCrypto from 'node:crypto';
import { appendFile, mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import * as nodeFsPromises from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentExternalSessionsInvocation } from '@happier-dev/plugin-sdk/sessions/external';

import { createCodeBuddyExternalSessionsContribution } from './contribution.js';

const counters = {
  opens: 0,
  bytesRead: 0,
  hashes: 0,
  readdirs: 0,
  opendirs: 0,
  stats: 0,
};

function resetCounters() {
  counters.opens = 0;
  counters.bytesRead = 0;
  counters.hashes = 0;
  counters.readdirs = 0;
  counters.opendirs = 0;
  counters.stats = 0;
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
    readdir: vi.fn(async (...args: Parameters<typeof actual.readdir>) => {
      counters.readdirs += 1;
      return actual.readdir(...args);
    }),
    opendir: vi.fn(async (...args: Parameters<typeof actual.opendir>) => {
      counters.opendirs += 1;
      return actual.opendir(...args);
    }),
    stat: vi.fn(async (...args: Parameters<typeof actual.stat>) => {
      counters.stats += 1;
      return actual.stat(...args);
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

function makeLine(index: number, padLen = 200) {
  return JSON.stringify({
    id: `m-${index}`,
    parentId: index > 0 ? `m-${index - 1}` : null,
    type: 'message',
    role: index % 2 === 0 ? 'user' : 'assistant',
    content: `message body ${index} ${'x'.repeat(padLen)}`,
    timestamp: 1788851500000 + index,
  }) + '\n';
}

describe('CodeBuddy external sessions performance cost contracts', () => {
  it('avoids full replay & per-line SHA-256 on metadata listing, skips deep subtrees, and uses ripgrep prefilter for content search', async () => {
    void nodeCrypto;
    void nodeFsPromises;
    const home = await mkdtemp(join(tmpdir(), 'happier-codebuddy-list-perf-'));
    roots.push(home);

    const sessionCount = 24;
    let targetFile = '';
    for (let i = 0; i < sessionCount; i++) {
      const projDir = join(home, 'projects', `proj-${String(i).padStart(2, '0')}`);
      await mkdir(projDir, { recursive: true });
      // Deep nested subtree that should NOT be walked
      const deepDir = join(projDir, `session-${i}`, 'subagents', 'deep');
      await mkdir(deepDir, { recursive: true });
      await writeFile(join(deepDir, 'sub.jsonl'), '{"type":"message","id":"sub","role":"user","content":"ignored"}\n');

      const file = join(projDir, `session-${String(i).padStart(2, '0')}.jsonl`);
      if (i === sessionCount - 1) targetFile = file;
      const lines = [
        JSON.stringify({ type: 'session-meta', cwd: `/work/proj-${i}` }) + '\n',
      ];
      for (let j = 0; j < 400; j++) lines.push(makeLine(j, 250));
      if (i === sessionCount - 1) {
        lines.push(JSON.stringify({ id: 'needle-msg', parentId: 'm-399', type: 'message', role: 'assistant', content: 'unique-codebuddy-needle-23', timestamp: 1788852000000 }) + '\n');
      }
      lines.push(JSON.stringify({ type: 'summary', summary: `Session Title ${i}` }) + '\n');
      await writeFile(file, lines.join(''));
      await utimes(file, 1700000000 + i, 1700000000 + i);
    }

    const contribution = createCodeBuddyExternalSessionsContribution({ CODEBUDDY_CONFIG_DIR: home });
    const rgRun = vi.fn(async ({ paths }: { paths: readonly string[] }) => ({
      exitCode: 0,
      stdout: paths.includes(targetFile) ? `${targetFile}\0` : '',
      stderr: '',
    }));
    const invocation: AgentExternalSessionsInvocation = {
      signal: new AbortController().signal,
      maxSerializedBytes: 1024 * 1024,
      exec: {} as never,
      managedEndpointRead: async () => { throw new Error('unused'); },
      ripgrep: { run: rgRun },
    };

    resetCounters();
    const first = await contribution.listCandidates({ ...invocation, source: { kind: 'codebuddyHome' }, maxItems: 1 });
    expect(first).toMatchObject({ ok: true, value: { candidates: [{ remoteSessionId: 'session-23' }] } });
    expect(counters.opens).toBe(1);

    // 1. Metadata listing across 24 sessions (~140KB each, ~3.4MB total)
    resetCounters();
    const tMeta = performance.now();
    const metaRes = await contribution.listCandidates({
      ...invocation,
      source: { kind: 'codebuddyHome' },
      maxItems: sessionCount,
      searchTarget: 'metadata',
    });
    const metaMs = performance.now() - tMeta;
    const metaMetrics = { ...counters, wallMs: Number(metaMs.toFixed(2)) };
    console.log('[perf:codebuddy:list-meta]', JSON.stringify({ sessionCount, ...metaMetrics }));

    expect(metaRes.ok).toBe(true);
    if (!metaRes.ok) throw new Error(metaRes.code);
    expect(metaRes.value.candidates).toHaveLength(sessionCount);
    expect(metaRes.value.candidates[0]).toMatchObject({ remoteSessionId: 'session-23', title: 'Session Title 23', cwd: '/work/proj-23' });
    expect(metaRes.value.candidates[sessionCount - 1]).toMatchObject({ remoteSessionId: 'session-00', title: 'Session Title 0', cwd: '/work/proj-0' });

    // 2. Content search with ripgrep prefilter admitting only 1 of 24 files
    resetCounters();
    rgRun.mockClear();
    const tContent = performance.now();
    const contentRes = await contribution.listCandidates({
      ...invocation,
      source: { kind: 'codebuddyHome' },
      maxItems: sessionCount,
      searchTarget: 'content',
      searchTerm: 'unique-codebuddy-needle-23',
    });
    const contentMs = performance.now() - tContent;
    const contentMetrics = { ...counters, rgCalls: rgRun.mock.calls.length, wallMs: Number(contentMs.toFixed(2)) };
    console.log('[perf:codebuddy:list-content]', JSON.stringify(contentMetrics));

    expect(contentRes).toMatchObject({
      ok: true,
      value: {
        contentCoverage: 'complete',
        candidates: [{ remoteSessionId: 'session-23', match: { sourceItemId: 'needle-msg' } }],
      },
    });

    // Cost contracts:
    // Metadata listing: depth-2 only (0 opendir), 0 SHA-256 hashes, <= 1 open per file!
    expect(metaMetrics.opendirs).toBe(0);
    expect(metaMetrics.hashes).toBe(0);
    expect(metaMetrics.opens).toBeLessThanOrEqual(sessionCount);

    // Content search: ripgrep prefiltered so only 1 session file is opened (<= 3 opens total)!
    expect(contentMetrics.rgCalls).toBe(1);
    expect(contentMetrics.opens).toBeLessThanOrEqual(3);
  });

  it('bounds FD opens, SHA-256 calls, JSON parses, and bytes read on large non-branched open, idle poll, and live append', async () => {
    const home = await mkdtemp(join(tmpdir(), 'happier-codebuddy-open-perf-'));
    roots.push(home);
    const projDir = join(home, 'projects', 'main-proj');
    await mkdir(projDir, { recursive: true });
    const file = join(projDir, 'big-session.jsonl');

    const lines = [JSON.stringify({ type: 'session-meta', cwd: '/work/main' }) + '\n'];
    for (let i = 0; i < 8_000; i++) lines.push(makeLine(i, 280));
    const fullContent = lines.join('');
    await writeFile(file, fullContent);
    const fileSize = Buffer.byteLength(fullContent);
    expect(fileSize).toBeGreaterThan(2_500_000);

    const contribution = createCodeBuddyExternalSessionsContribution({ CODEBUDDY_CONFIG_DIR: home });
    const source = { kind: 'codebuddyHome', sessionFile: file };
    const invocation: AgentExternalSessionsInvocation = {
      signal: new AbortController().signal,
      maxSerializedBytes: 1024 * 1024,
      exec: {} as never,
      managedEndpointRead: async () => { throw new Error('unused'); },
      ripgrep: { run: async () => ({ exitCode: 0, stdout: `${file}\0`, stderr: '' }) },
    };

    // 1. Initial open (20 items)
    const parseSpy = vi.spyOn(JSON, 'parse');
    resetCounters();
    const tOpen = performance.now();
    const opened = await contribution.pageTranscript({ ...invocation, source, remoteSessionId: 'big-session', direction: 'older', maxItems: 20 });
    const openMs = performance.now() - tOpen;
    const openParses = parseSpy.mock.calls.length;
    parseSpy.mockRestore();
    const openMetrics = { ...counters, jsonParses: openParses, wallMs: Number(openMs.toFixed(2)) };
    console.log('[perf:codebuddy:open]', JSON.stringify({ fileSize, ...openMetrics }));

    expect(opened.ok).toBe(true);
    if (!opened.ok || !opened.value.tailCursor) throw new Error('expected ok page');
    expect(opened.value.items).toHaveLength(20);
    expect(opened.value.items.at(-1)?.id).toBe('m-7999');

    // 2. Idle readAfterTranscript
    resetCounters();
    const tIdle = performance.now();
    const idle = await contribution.readAfterTranscript({ ...invocation, source, remoteSessionId: 'big-session', cursor: opened.value.tailCursor, maxItems: 20 });
    const idleMs = performance.now() - tIdle;
    const idleMetrics = { ...counters, wallMs: Number(idleMs.toFixed(2)) };
    console.log('[perf:codebuddy:idle]', JSON.stringify(idleMetrics));
    expect(idle).toMatchObject({ ok: true, value: { outcome: 'already_current' } });

    // 3. Active append readAfterTranscript (append 1 line)
    await appendFile(file, makeLine(8000, 100));
    resetCounters();
    const tAppend = performance.now();
    const appended = await contribution.readAfterTranscript({ ...invocation, source, remoteSessionId: 'big-session', cursor: opened.value.tailCursor, maxItems: 20 });
    const appendMs = performance.now() - tAppend;
    const appendMetrics = { ...counters, wallMs: Number(appendMs.toFixed(2)) };
    console.log('[perf:codebuddy:append]', JSON.stringify(appendMetrics));

    expect(appended).toMatchObject({ ok: true, value: { outcome: 'advanced', items: [{ id: 'm-8000' }], hasMore: false } });

    // Cost contracts:
    // Open: single handle for raw marker scan + single handle for backward page, bounded witness hash (NOT 8000 hashes!), NOT 8000 JSON.parses!
    expect(openMetrics.opens).toBeLessThanOrEqual(3);
    expect(openMetrics.hashes).toBeLessThanOrEqual(4);
    expect(openMetrics.jsonParses).toBeLessThan(1_500);

    // Idle: 0 opens, 0 bytes read, 0 hashes.
    expect(idleMetrics.opens).toBe(0);
    expect(idleMetrics.bytesRead).toBe(0);
    expect(idleMetrics.hashes).toBe(0);

    // Live append: incremental delta only! <= 2 opens, <= 48KB bytes read, <= 4 hashes!
    expect(appendMetrics.opens).toBeLessThanOrEqual(2);
    expect(appendMetrics.bytesRead).toBeLessThan(48_000);
    expect(appendMetrics.hashes).toBeLessThanOrEqual(4);
  });
});
