import * as crypto from 'node:crypto';
import * as fsPromises from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { listGeminiChatSessionFiles, geminiChatSessionFileNameMatchesSessionId } from '../../../connectedServices/chatSessionFiles.js';
import { geminiExternalSessionsContribution } from './contribution.js';

const counters = vi.hoisted(() => ({
  readFileBytes: 0,
  openReadBytes: 0,
  realpathCalls: 0,
  readdirCalls: 0,
  createHashCalls: 0,
  reset() {
    this.readFileBytes = 0;
    this.openReadBytes = 0;
    this.realpathCalls = 0;
    this.readdirCalls = 0;
    this.createHashCalls = 0;
  },
}));

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    realpath: async (...args: Parameters<typeof actual.realpath>) => {
      counters.realpathCalls += 1;
      return actual.realpath(...args);
    },
    readdir: async (...args: Parameters<typeof actual.readdir>) => {
      counters.readdirCalls += 1;
      return actual.readdir(...args);
    },
    readFile: async (...args: Parameters<typeof actual.readFile>) => {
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

function buildGeminiJsonl(sessionId: string, projectSlug: string, messageCount: number, payloadSize = 900): string {
  const lines: string[] = [
    JSON.stringify({
      sessionId,
      projectHash: projectSlug,
      startTime: '2026-10-20T10:00:00.000Z',
      lastUpdated: '2026-10-20T10:05:00.000Z',
      summary: `Summary ${sessionId}`,
    }),
  ];
  for (let i = 0; i < messageCount; i += 1) {
    lines.push(JSON.stringify({
      id: `m-${i}`,
      timestamp: new Date(1_760_954_400_000 + i * 1000).toISOString(),
      type: i % 2 === 0 ? 'user' : 'gemini',
      content: `gemini-body-${sessionId}-${i} ${'b'.repeat(payloadSize)}`,
    }));
  }
  return lines.join('\n') + '\n';
}

describe('Gemini external sessions performance cost contracts', () => {
  it('listGeminiChatSessionFiles canonicalizes each chats dir once and matches both .jsonl and .json filenames', async () => {
    expect(geminiChatSessionFileNameMatchesSessionId('session-2026-10-20-12345678.jsonl', '12345678-aaaa-bbbb-cccc-dddddddddddd')).toBe(true);
    expect(geminiChatSessionFileNameMatchesSessionId('session-2026-10-20-12345678.json', '12345678-aaaa-bbbb-cccc-dddddddddddd')).toBe(true);

    const root = await fsPromises.mkdtemp(join(tmpdir(), 'happier-gemini-list-perf-'));
    roots.push(root);
    const geminiDir = join(root, '.gemini');
    const projectsCount = 12;
    const filesPerProject = 8;
    for (let p = 0; p < projectsCount; p += 1) {
      const chats = join(geminiDir, 'tmp', `proj-${p}`, 'chats');
      await fsPromises.mkdir(chats, { recursive: true });
      for (let f = 0; f < filesPerProject; f += 1) {
        const sid = `p${p}f${f}0000-0000-0000-0000-000000000000`;
        await fsPromises.writeFile(join(chats, `session-${p}-${f}.jsonl`), JSON.stringify({ sessionId: sid, projectHash: `proj-${p}` }) + '\n');
      }
    }

    counters.reset();
    const listed = await listGeminiChatSessionFiles(geminiDir);
    expect(listed).toHaveLength(projectsCount * filesPerProject);
    console.info(JSON.stringify({ metric: 'gemini.listChatSessionFiles', files: listed.length, realpathCalls: counters.realpathCalls }));
    // Previously called realpath once per file (96 + 1 = 97); canonicalizing chats dir once => <= projectsCount + 2!
    expect(counters.realpathCalls).toBeLessThanOrEqual(projectsCount + 2);
  });

  it('load() prefilters non-preferred files with 16KB head reads instead of replaying every file', async () => {
    const root = await fsPromises.mkdtemp(join(tmpdir(), 'happier-gemini-load-perf-'));
    roots.push(root);
    const geminiDir = join(root, '.gemini');
    const chats = join(geminiDir, 'tmp', 'proj-a', 'chats');
    await fsPromises.mkdir(chats, { recursive: true });

    const fileCount = 24;
    let totalCorpusBytes = 0;
    let targetSessionId = '';
    for (let i = 0; i < fileCount; i += 1) {
      const sid = `sid${String(i).padStart(5, '0')}-aaaa-bbbb-cccc-dddddddddddd`;
      // Deliberately use filenames that do NOT include shortId so load() hits the non-preferred scan path!
      const p = join(chats, `session-nonpref-${String(i).padStart(3, '0')}.jsonl`);
      await fsPromises.writeFile(p, buildGeminiJsonl(sid, 'proj-a', 80, 1200));
      totalCorpusBytes += (await fsPromises.stat(p)).size;
      if (i === fileCount - 1) targetSessionId = sid;
    }

    counters.reset();
    const t0 = performance.now();
    const resolved = await geminiExternalSessionsContribution.resolveLinkIdentity({
      source: { kind: 'geminiConfigDir', configDir: geminiDir },
      remoteSessionId: targetSessionId,
      signal: new AbortController().signal,
    });
    const elapsedMs = performance.now() - t0;
    expect(resolved.ok).toBe(true);
    const totalBytesRead = counters.readFileBytes + counters.openReadBytes;
    console.info(JSON.stringify({ metric: 'gemini.load.nonPreferred', totalCorpusBytes, totalBytesRead, elapsedMs: +elapsedMs.toFixed(2) }));
    expect(totalBytesRead).toBeLessThan(totalCorpusBytes * 0.35);
  });

  it('readAfterTranscript achieves 0-byte 0-readdir idle polls and O(delta) incremental .jsonl appends while handling rewind & hasMore', async () => {
    const root = await fsPromises.mkdtemp(join(tmpdir(), 'happier-gemini-tail-perf-'));
    roots.push(root);
    const geminiDir = join(root, '.gemini');
    const chats = join(geminiDir, 'tmp', 'proj-a', 'chats');
    await fsPromises.mkdir(chats, { recursive: true });
    await fsPromises.writeFile(join(geminiDir, 'projects.json'), JSON.stringify({ projects: { '/repo': 'proj-a' } }));
    const sid = '8b6e1959-546e-4a3b-a6c2-4c1d6109f210';
    const path = join(chats, 'session-2026-10-20-8b6e1959.jsonl');
    await fsPromises.writeFile(path, buildGeminiJsonl(sid, 'proj-a', 300, 1500));
    const fileSize = (await fsPromises.stat(path)).size;

    const req = {
      source: { kind: 'geminiConfigDir' as const, configDir: geminiDir },
      remoteSessionId: sid,
      signal: new AbortController().signal,
      maxItems: 50,
      maxSerializedBytes: 1024 * 1024,
    };

    const initial = await geminiExternalSessionsContribution.pageTranscript({ ...req, direction: 'older', maxItems: 10 });
    expect(initial.ok).toBe(true);
    if (!initial.ok || !initial.value.tailCursor) throw new Error('Expected initial page');

    // 1. Idle poll: 0 readdir, 0 bytes read!
    counters.reset();
    const t0 = performance.now();
    const idle = await geminiExternalSessionsContribution.readAfterTranscript({ ...req, cursor: initial.value.tailCursor });
    const idleMs = performance.now() - t0;
    expect(idle).toMatchObject({ ok: true, value: { outcome: 'already_current' } });
    const idleBytes = counters.readFileBytes + counters.openReadBytes;
    console.info(JSON.stringify({ metric: 'gemini.readAfter.idle', fileSize, idleBytes, readdirCalls: counters.readdirCalls, elapsedMs: +idleMs.toFixed(2) }));
    expect(counters.readdirCalls).toBe(0);
    expect(idleBytes).toBe(0);

    // 2. Incremental .jsonl append of 2 messages: O(delta) bytes read!
    await fsPromises.appendFile(path, [
      JSON.stringify({ id: 'm-300', timestamp: '2026-10-20T11:00:00.000Z', type: 'user', content: 'delta one' }),
      JSON.stringify({ id: 'm-301', timestamp: '2026-10-20T11:00:01.000Z', type: 'gemini', content: 'delta two' }),
    ].join('\n') + '\n');

    counters.reset();
    const t1 = performance.now();
    const adv1 = await geminiExternalSessionsContribution.readAfterTranscript({ ...req, cursor: initial.value.tailCursor, maxItems: 1 });
    const adv1Ms = performance.now() - t1;
    expect(adv1).toMatchObject({ ok: true, value: { outcome: 'advanced', hasMore: true, items: [{ id: 'm-300' }] } });
    if (!adv1.ok || adv1.value.outcome !== 'advanced') throw new Error('Expected advanced');
    const appendBytes = counters.readFileBytes + counters.openReadBytes;
    console.info(JSON.stringify({ metric: 'gemini.readAfter.append', fileSize, appendBytes, readdirCalls: counters.readdirCalls, elapsedMs: +adv1Ms.toFixed(2) }));
    expect(counters.readdirCalls).toBe(0);
    expect(appendBytes).toBeLessThan(32 * 1024);

    // 3. Follow-up after hasMore: true returns m-301 even with unchanged file!
    const adv2 = await geminiExternalSessionsContribution.readAfterTranscript({ ...req, cursor: adv1.value.nextCursor, maxItems: 10 });
    expect(adv2).toMatchObject({ ok: true, value: { outcome: 'advanced', hasMore: false, items: [{ id: 'm-301' }] } });
    if (!adv2.ok || adv2.value.outcome !== 'advanced') throw new Error('Expected second advanced');

    // 4. Subsequent idle poll -> 0 bytes read!
    counters.reset();
    const idle2 = await geminiExternalSessionsContribution.readAfterTranscript({ ...req, cursor: adv2.value.nextCursor });
    expect(idle2).toMatchObject({ ok: true, value: { outcome: 'already_current' } });
    expect(counters.readFileBytes + counters.openReadBytes).toBe(0);

    // 5. $rewindTo MUST fall back to full replay and return source_replaced!
    await fsPromises.appendFile(path, JSON.stringify({ $rewindTo: 'm-10' }) + '\n');
    const rewound = await geminiExternalSessionsContribution.readAfterTranscript({ ...req, cursor: adv2.value.nextCursor });
    expect(rewound).toMatchObject({ ok: true, value: { outcome: 'source_replaced' } });
  });

  it('pageTranscript sizes byte budgets in O(P) without O(P*N) shrink hashing loops', async () => {
    const root = await fsPromises.mkdtemp(join(tmpdir(), 'happier-gemini-shrink-perf-'));
    roots.push(root);
    const geminiDir = join(root, '.gemini');
    const chats = join(geminiDir, 'tmp', 'proj-a', 'chats');
    await fsPromises.mkdir(chats, { recursive: true });
    const sid = '8b6e1959-546e-4a3b-a6c2-4c1d6109f210';
    await fsPromises.writeFile(join(chats, 'session-2026-10-20-8b6e1959.jsonl'), buildGeminiJsonl(sid, 'proj-a', 150, 800));

    counters.reset();
    const t0 = performance.now();
    const page = await geminiExternalSessionsContribution.pageTranscript({
      source: { kind: 'geminiConfigDir', configDir: geminiDir },
      remoteSessionId: sid,
      direction: 'older',
      maxItems: 100,
      maxSerializedBytes: 18_000,
      signal: new AbortController().signal,
    });
    const elapsedMs = performance.now() - t0;

    expect(page.ok).toBe(true);
    if (!page.ok) throw new Error(page.code);
    expect(page.value.hasMore).toBe(true);
    expect(page.value.items.length).toBeGreaterThan(5);
    expect(page.value.items.length).toBeLessThan(30);
    expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThanOrEqual(18_000);
    // Measure shrink iterations: previously ~85 shrink iterations × 5 createHash calls = 425+ createHash calls!
    // With O(P) sizing (and even with rolling item digest if used), wait: check that pageTranscript with tight budget does NO more hashing than with loose budget!
    const tightHashes = counters.createHashCalls;
    counters.reset();
    const loose = await geminiExternalSessionsContribution.pageTranscript({
      source: { kind: 'geminiConfigDir', configDir: geminiDir },
      remoteSessionId: sid,
      direction: 'older',
      maxItems: 100,
      maxSerializedBytes: 2 * 1024 * 1024,
      signal: new AbortController().signal,
    });
    expect(loose.ok).toBe(true);
    const looseHashes = counters.createHashCalls;
    console.info(JSON.stringify({ metric: 'gemini.pageTranscript.shrink', itemsReturned: page.value.items.length, tightHashes, looseHashes, elapsedMs: +elapsedMs.toFixed(2) }));
    // Tight budget should NOT multiply hashing by shrink iterations!
    expect(tightHashes).toBeLessThanOrEqual(looseHashes + 10);
  });
});
