import * as crypto from 'node:crypto';
import * as fsPromises from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import '@happier-dev/protocol/workflows/workflowV1';
import type { AgentExternalSessionsContribution } from '@happier-dev/plugin-sdk/sessions/external';
import { createDroidExternalSessionsContribution } from './contribution.js';

const counters = vi.hoisted(() => ({
  readFileBytes: 0,
  readFileCalls: 0,
  openReadBytes: 0,
  createHashCalls: 0,
  reset() {
    this.readFileBytes = 0;
    this.readFileCalls = 0;
    this.openReadBytes = 0;
    this.createHashCalls = 0;
  },
}));

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    readFile: async (...args: Parameters<typeof actual.readFile>) => {
      counters.readFileCalls += 1;
      const result = await actual.readFile(...args);
      counters.readFileBytes += typeof result === 'string' ? Buffer.byteLength(result) : result.byteLength;
      return result;
    },
    open: async (...args: Parameters<typeof actual.open>) => {
      const handle = await actual.open(...args);
      const origRead = handle.read.bind(handle);
      handle.read = (async (...readArgs: Parameters<typeof handle.read>) => {
        const res = await origRead(...readArgs);
        counters.openReadBytes += res.bytesRead;
        return res;
      }) as typeof handle.read;
      return handle;
    },
  };
});

vi.mock('node:crypto', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:crypto')>();
  return {
    ...actual,
    createHash: (...args: Parameters<typeof actual.createHash>) => {
      counters.createHashCalls += 1;
      return actual.createHash(...args);
    },
  };
});

const roots: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(roots.splice(0).map(root => fsPromises.rm(root, { recursive: true, force: true })));
});

function buildDroidSessionLines(sessionId: string, messageCount: number, payloadSize = 800, includeTools = false): string {
  const lines: string[] = [
    JSON.stringify({ type: 'session_start', id: sessionId, version: 2, title: `Title ${sessionId}`, cwd: '/workspace/proj' }),
  ];
  let parentId: string | null = null;
  for (let i = 0; i < messageCount; i += 1) {
    const id = `msg-${i}`;
    const content: unknown[] = [{ type: 'text', text: `body-${sessionId}-${i} ${'a'.repeat(payloadSize)}` }];
    if (includeTools && i % 2 === 1) {
      content.push({ type: 'tool_use', id: `call-${i}`, name: 'Read', input: { path: `/file/${i}.ts` } });
    }
    lines.push(JSON.stringify({
      type: 'message',
      id,
      parentId,
      timestamp: new Date(1_760_000_000_000 + i * 1000).toISOString(),
      message: { role: i % 2 === 0 ? 'user' : 'assistant', content },
    }));
    parentId = id;
  }
  return lines.join('\n') + '\n';
}

async function createMultiFileFixture(fileCount: number, messagesPerFile: number, payloadSize = 1000) {
  const home = await fsPromises.mkdtemp(join(tmpdir(), 'happier-droid-perf-'));
  roots.push(home);
  const factoryDir = join(home, '.factory');
  const dir = join(factoryDir, 'sessions', '-workspace');
  await fsPromises.mkdir(dir, { recursive: true });
  const files: { sessionId: string; path: string }[] = [];
  for (let i = 0; i < fileCount; i += 1) {
    const sessionId = `session-${String(i).padStart(3, '0')}`;
    const filePath = join(dir, `${sessionId}.jsonl`);
    await fsPromises.writeFile(filePath, buildDroidSessionLines(sessionId, messagesPerFile, payloadSize, i === fileCount - 1));
    files.push({ sessionId, path: filePath });
  }
  const contribution: AgentExternalSessionsContribution = createDroidExternalSessionsContribution({ env: { HOME: home, USERPROFILE: home } });
  const baseRequest = {
    source: { kind: 'droidFactoryDir' as const, factoryDir },
    signal: new AbortController().signal,
    maxItems: 100,
    maxSerializedBytes: 2 * 1024 * 1024,
  };
  return { contribution, baseRequest, files, factoryDir };
}

describe('Droid external sessions performance cost contracts', () => {
  it('resolves a session link by inventory without decoding any transcript bodies', async () => {
    const { contribution, baseRequest, files } = await createMultiFileFixture(25, 80, 1200);
    const target = files[files.length - 1]!;

    counters.reset();
    const resolved = await contribution.resolveLinkIdentity({ ...baseRequest, remoteSessionId: target.sessionId });
    expect(resolved).toMatchObject({ ok: true, value: {
      remoteSessionId: target.sessionId, linkData: { sessionFilePath: target.path },
    } });
    expect(counters.createHashCalls).toBe(0);
    expect(counters.readFileBytes + counters.openReadBytes).toBeLessThanOrEqual(files.length * 16_384);
  });

  it('reopens a supplied link from one header and rejects a different session ID', async () => {
    const { contribution, baseRequest, files } = await createMultiFileFixture(2, 80, 1200);
    const target = files[0]!;
    const other = files[1]!;
    const request = { ...baseRequest, remoteSessionId: target.sessionId, linkData: { sessionFilePath: target.path } };

    counters.reset();
    expect(await contribution.resolveLinkedIdentity(request)).toMatchObject({ ok: true, value: {
      remoteSessionId: target.sessionId, linkData: { sessionFilePath: target.path },
    } });
    expect(counters.createHashCalls).toBe(0);
    expect(counters.readFileBytes + counters.openReadBytes).toBeLessThanOrEqual(16_384);
    expect(await contribution.resolveLinkedIdentity({ ...request, remoteSessionId: other.sessionId }))
      .toMatchObject({ ok: false, code: 'source_invalid' });
  });

  it('listCandidates metadata mode skips full-file reads & SHA-256, and content mode prefilters via ripgrep once', async () => {
    const { contribution, baseRequest, files } = await createMultiFileFixture(25, 80, 1200);
    const target = files[12]!;
    const totalCorpusBytes = (await Promise.all(files.map(f => fsPromises.stat(f.path)))).reduce((s, st) => s + st.size, 0);

    counters.reset();
    const t0 = performance.now();
    const metaResult = await contribution.listCandidates({ ...baseRequest, maxItems: 50 });
    const metaMs = performance.now() - t0;
    expect(metaResult.ok).toBe(true);
    if (!metaResult.ok) throw new Error(metaResult.code);
    expect(metaResult.value.candidates).toHaveLength(25);
    const metaBytesRead = counters.readFileBytes + counters.openReadBytes;
    console.info(JSON.stringify({ metric: 'droid.listCandidates.metadata', totalCorpusBytes, metaBytesRead, createHashCalls: counters.createHashCalls, elapsedMs: +metaMs.toFixed(2) }));
    expect(metaBytesRead).toBeLessThan(totalCorpusBytes * 0.25);
    expect(counters.createHashCalls).toBe(0);

    // Content search with ripgrep matching only 1 file
    let rgCalls = 0;
    counters.reset();
    const t1 = performance.now();
    const contentResult = await contribution.listCandidates({
      ...baseRequest,
      searchTarget: 'content',
      searchTerm: `body-${target.sessionId}-5`,
      ripgrep: {
        run: async () => {
          rgCalls += 1;
          return { exitCode: 0, stdout: target.path + '\0', stderr: '' };
        },
      },
    });
    const contentMs = performance.now() - t1;
    expect(contentResult.ok).toBe(true);
    if (!contentResult.ok) throw new Error(contentResult.code);
    expect(contentResult.value.candidates).toHaveLength(1);
    expect(contentResult.value.candidates[0]?.remoteSessionId).toBe(target.sessionId);
    const contentBytesRead = counters.readFileBytes + counters.openReadBytes;
    console.info(JSON.stringify({ metric: 'droid.listCandidates.content', totalCorpusBytes, contentBytesRead, rgCalls, elapsedMs: +contentMs.toFixed(2) }));
    expect(rgCalls).toBeLessThanOrEqual(2);
    expect(contentBytesRead).toBeLessThan(totalCorpusBytes * 0.35);
  });

  it('readAfterTranscript achieves 0-byte idle polls and O(delta) incremental appends while preserving fork & hasMore semantics', async () => {
    const { contribution, baseRequest, files } = await createMultiFileFixture(1, 300, 1500);
    const target = files[0]!;
    const fileSize = (await fsPromises.stat(target.path)).size;
    const source = { ...baseRequest.source, sessionFilePath: target.path };

    const initial = await contribution.pageTranscript({ ...baseRequest, source, remoteSessionId: target.sessionId, direction: 'older', maxItems: 10 });
    expect(initial.ok).toBe(true);
    if (!initial.ok || !initial.value.tailCursor) throw new Error('Expected initial page');

    // 1. Idle poll: 0 bytes read, 0 SHA-256
    counters.reset();
    const t0 = performance.now();
    const idle = await contribution.readAfterTranscript({ ...baseRequest, source, remoteSessionId: target.sessionId, cursor: initial.value.tailCursor });
    const idleMs = performance.now() - t0;
    expect(idle).toMatchObject({ ok: true, value: { outcome: 'already_current' } });
    const idleBytes = counters.readFileBytes + counters.openReadBytes;
    console.info(JSON.stringify({ metric: 'droid.readAfter.idle', fileSize, idleBytes, createHashCalls: counters.createHashCalls, elapsedMs: +idleMs.toFixed(2) }));
    expect(idleBytes).toBe(0);
    expect(counters.createHashCalls).toBe(0);

    // 2. Incremental append of 2 messages: reads only delta + bounded witness, NOT full file!
    const append1 = JSON.stringify({
      type: 'message', id: 'msg-300', parentId: 'msg-299', timestamp: '2026-07-13T21:00:00.000Z',
      message: { role: 'user', content: [{ type: 'text', text: 'appended one' }] },
    }) + '\n';
    const append2 = JSON.stringify({
      type: 'message', id: 'msg-301', parentId: 'msg-300', timestamp: '2026-07-13T21:00:01.000Z',
      message: { role: 'assistant', content: [{ type: 'text', text: 'appended two' }] },
    }) + '\n';
    await fsPromises.appendFile(target.path, append1 + append2);

    counters.reset();
    const t1 = performance.now();
    const adv1 = await contribution.readAfterTranscript({ ...baseRequest, source, remoteSessionId: target.sessionId, cursor: initial.value.tailCursor, maxItems: 1 });
    const adv1Ms = performance.now() - t1;
    expect(adv1).toMatchObject({ ok: true, value: { outcome: 'advanced', hasMore: true } });
    if (!adv1.ok || adv1.value.outcome !== 'advanced') throw new Error('Expected advanced');
    const appendBytes = counters.readFileBytes + counters.openReadBytes;
    console.info(JSON.stringify({ metric: 'droid.readAfter.append', fileSize, appendBytes, createHashCalls: counters.createHashCalls, elapsedMs: +adv1Ms.toFixed(2) }));
    expect(appendBytes).toBeLessThan(32 * 1024);

    // 3. Follow-up after hasMore: true MUST still return the second appended item even though file did not change!
    const adv2 = await contribution.readAfterTranscript({ ...baseRequest, source, remoteSessionId: target.sessionId, cursor: adv1.value.nextCursor, maxItems: 10 });
    expect(adv2).toMatchObject({ ok: true, value: { outcome: 'advanced', hasMore: false } });
    if (!adv2.ok || adv2.value.outcome !== 'advanced') throw new Error('Expected second advanced');
    expect(JSON.stringify(adv2.value.items)).toContain('appended two');

    // 4. Consecutive idle poll after incremental cursor -> 0 bytes read!
    counters.reset();
    const idle2 = await contribution.readAfterTranscript({ ...baseRequest, source, remoteSessionId: target.sessionId, cursor: adv2.value.nextCursor });
    expect(idle2).toMatchObject({ ok: true, value: { outcome: 'already_current' } });
    expect(counters.readFileBytes + counters.openReadBytes).toBe(0);

    // 5. Branch fork from an earlier parent MUST still report source_replaced!
    await fsPromises.appendFile(target.path, JSON.stringify({
      type: 'message', id: 'msg-fork', parentId: 'msg-10', timestamp: '2026-07-13T21:00:02.000Z',
      message: { role: 'assistant', content: [{ type: 'text', text: 'forked branch' }] },
    }) + '\n');
    const forked = await contribution.readAfterTranscript({ ...baseRequest, source, remoteSessionId: target.sessionId, cursor: adv2.value.nextCursor });
    expect(forked).toMatchObject({ ok: true, value: { outcome: 'source_replaced' } });
  });

  it('pageTranscript sizes byte budgets in O(P) without O(P*N) shrink hashing loops', async () => {
    const { contribution, baseRequest, files } = await createMultiFileFixture(1, 150, 800);
    const target = files[0]!;
    const source = { ...baseRequest.source, sessionFilePath: target.path };

    counters.reset();
    const t0 = performance.now();
    // Tight budget forces shrinking from maxItems=100 down to ~15 items
    const page = await contribution.pageTranscript({ ...baseRequest, source, remoteSessionId: target.sessionId, direction: 'older', maxItems: 100, maxSerializedBytes: 18_000 });
    const elapsedMs = performance.now() - t0;

    expect(page.ok).toBe(true);
    if (!page.ok) throw new Error(page.code);
    expect(page.value.hasMore).toBe(true);
    expect(page.value.items.length).toBeGreaterThan(5);
    expect(page.value.items.length).toBeLessThan(30);
    expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThanOrEqual(18_000);
    console.info(JSON.stringify({ metric: 'droid.pageTranscript.shrink', itemsReturned: page.value.items.length, createHashCalls: counters.createHashCalls, elapsedMs: +elapsedMs.toFixed(2) }));
    // O(P*N) loop did >160 createHash calls (2 per shrink iteration); O(P) does <= 12 total!
    expect(counters.createHashCalls).toBeLessThan(20);
  });
});
