import * as crypto from 'node:crypto';
import * as fsPromises from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildAuggieNativeSession } from './__fixtures__/nativeSession.test-support.js';
import { createAuggieExternalSessionsContribution } from './contribution.js';

const counters = vi.hoisted(() => ({
  opens: 0,
  bytes: 0,
  directories: [] as string[],
  readFileCalls: 0,
  readFileBytes: 0,
  createHashCalls: 0,
  reset() {
    this.opens = 0;
    this.bytes = 0;
    this.directories = [];
    this.readFileCalls = 0;
    this.readFileBytes = 0;
    this.createHashCalls = 0;
  },
}));

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    open: (async (...args: Parameters<typeof actual.open>) => {
      const handle = await actual.open(...args);
      counters.opens += 1;
      const read = handle.read.bind(handle);
      handle.read = (async (...readArgs: Parameters<typeof read>) => {
        const result = await read(...readArgs);
        counters.bytes += result.bytesRead;
        return result;
      }) as typeof handle.read;
      return handle;
    }) as typeof actual.open,
    readdir: (async (...args: Parameters<typeof actual.readdir>) => {
      counters.directories.push(String(args[0]));
      return actual.readdir(...args);
    }) as typeof actual.readdir,
    readFile: async (...args: Parameters<typeof actual.readFile>) => {
      counters.readFileCalls += 1;
      const result = await actual.readFile(...args);
      counters.readFileBytes += typeof result === 'string' ? Buffer.byteLength(result) : result.byteLength;
      return result;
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

async function setupAuggiePerf(sessionCount: number, exchangesPerSession: number, payloadSize = 800) {
  const temporaryHome = await fsPromises.mkdtemp(join(tmpdir(), 'happier-auggie-perf-'));
  roots.push(temporaryHome);
  const home = await fsPromises.realpath(temporaryHome);
  const sessionsDir = join(home, '.augment', 'sessions');
  await fsPromises.mkdir(sessionsDir, { recursive: true });
  for (let s = 0; s < sessionCount; s += 1) {
    const id = `session-${String(s).padStart(3, '0')}`;
    const texts = Array.from({ length: exchangesPerSession }, (_, i) => `auggie-${id}-${i} ${'c'.repeat(payloadSize)}`);
    const data = buildAuggieNativeSession(texts);
    data.sessionId = id;
    await fsPromises.writeFile(join(sessionsDir, `${id}.json`), JSON.stringify(data));
  }
  const contribution = createAuggieExternalSessionsContribution({ HOME: home, USERPROFILE: home });
  const baseReq = {
    source: { kind: 'auggieHome' as const, augmentHome: join(home, '.augment') },
    signal: new AbortController().signal,
    maxItems: 100,
    maxSerializedBytes: 2 * 1024 * 1024,
  };
  return { contribution, baseReq, sessionsDir };
}

function nativeJournal(id: string, messageCount: number, malformed = false) {
  const timestamp = '2026-12-09T10:00:00.000Z';
  const texts = Array.from({ length: messageCount }, (_, index) => `Prompt ${index}: ${'x'.repeat(46)}`);
  const rows = [
    JSON.stringify({ type: 'session', version: 3, id, timestamp, cwd: '/fixture' }),
    ...texts.map((text, index) => JSON.stringify({
      type: 'message', id: `row-${index}`, parentId: index ? `row-${index - 1}` : null, timestamp,
      message: { role: 'user', content: [{ type: 'text', text }], timestamp: Date.parse(timestamp) },
    })),
  ];
  if (malformed) rows.splice(Math.floor(rows.length / 2), 0, '{malformed');
  return { journal: rows.join('\n') + '\n', texts };
}

function journalMetrics(journalsDir: string) {
  return {
    opens: counters.opens,
    bytes: counters.bytes,
    projectEnumerations: counters.directories.filter(directory => directory.startsWith(join(journalsDir, 'project-'))).length,
  };
}

describe('Auggie external sessions performance cost contracts', () => {
  it.each([2, 20])('resolves %i listed journal identities without enumerating projects again', async journalCount => {
    const { contribution, baseReq, sessionsDir } = await setupAuggiePerf(0, 0);
    const journalsDir = join(sessionsDir, '..', 'sessions-v2');
    const ids = [];
    let totalBytes = 0;
    for (let index = 0; index < journalCount; index += 1) {
      const id = `11111111-2222-4333-8444-${String(index).padStart(12, '0')}`;
      const projectDir = join(journalsDir, `project-${index}`);
      const { journal } = nativeJournal(id, 2);
      await fsPromises.mkdir(projectDir, { recursive: true });
      await fsPromises.writeFile(join(projectDir, `${id}.jsonl`), journal);
      ids.push(id);
      totalBytes += Buffer.byteLength(journal);
    }

    counters.reset();
    const listed = await contribution.listCandidates({ ...baseReq, includeTitles: false });
    if (!listed.ok) throw new Error(listed.code);
    expect(listed.value.candidates.map(candidate => candidate.remoteSessionId)).toEqual(ids);
    const listMetrics = journalMetrics(journalsDir);
    expect(listMetrics).toEqual({ opens: journalCount, bytes: totalBytes, projectEnumerations: journalCount });

    counters.reset();
    const identities = await Promise.all(listed.value.candidates.map(candidate => contribution.resolveLinkIdentity({
      ...baseReq, remoteSessionId: candidate.remoteSessionId, linkData: candidate.linkData,
    })));
    expect(identities).toEqual(ids.map(remoteSessionId => ({
      ok: true, value: { source: baseReq.source, remoteSessionId, linkData: {} },
    })));
    const identityMetrics = journalMetrics(journalsDir);
    console.info(JSON.stringify({ journalCount, listMetrics, identityMetrics }));
    expect(identityMetrics).toEqual({ opens: journalCount, bytes: totalBytes, projectEnumerations: 0 });
  });

  it.each([65, 2001])('folds a %i-row journal in one read while preserving records and diagnostics', async rowCount => {
    const { contribution, baseReq, sessionsDir } = await setupAuggiePerf(0, 0);
    const journalsDir = join(sessionsDir, '..', 'sessions-v2');
    const projectDir = join(journalsDir, 'project-a');
    const remoteSessionId = '11111111-2222-4333-8444-555555555555';
    const { journal, texts } = nativeJournal(remoteSessionId, rowCount - 2, true);
    await fsPromises.mkdir(projectDir, { recursive: true });
    await fsPromises.writeFile(join(projectDir, `${remoteSessionId}.jsonl`), journal);

    counters.reset();
    const page = await contribution.pageTranscript({
      ...baseReq, remoteSessionId, direction: 'older', maxItems: rowCount,
    });
    if (!page.ok) throw new Error(page.code);
    expect(page.value.items.map(item => item.raw)).toEqual(texts.map(text => ({
      role: 'user', content: { type: 'text', text },
    })));
    expect(page.value.diagnostics).toEqual([{ code: 'unsupported_record', severity: 'required', count: 1, positions: [] }]);
    expect(page.value.hasMore).toBe(false);
    const metrics = journalMetrics(journalsDir);
    console.info(JSON.stringify({ rowCount, fixtureBytes: Buffer.byteLength(journal), ...metrics }));
    expect(metrics).toEqual({ opens: 1, bytes: Buffer.byteLength(journal), projectEnumerations: 1 });
  });

  it('listCandidates content search reads each session ONCE without 2x readFile or 2x full-session SHA-256', async () => {
    const { contribution, baseReq } = await setupAuggiePerf(20, 40, 600);

    counters.reset();
    const t0 = performance.now();
    const result = await contribution.listCandidates({
      ...baseReq,
      searchTarget: 'content',
      searchTerm: 'auggie-session-010-15',
    });
    const elapsedMs = performance.now() - t0;

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(result.code);
    expect(result.value.candidates).toHaveLength(1);
    expect(result.value.candidates[0]?.remoteSessionId).toBe('session-010');
    console.info(JSON.stringify({ metric: 'auggie.listCandidates.content', readFileCalls: counters.readFileCalls, createHashCalls: counters.createHashCalls, elapsedMs: +elapsedMs.toFixed(2) }));
    // Previously 2x readFile (40 calls) and 2x fingerprint(session) (41 createHash calls)
    expect(counters.readFileCalls).toBe(20);
    expect(counters.createHashCalls).toBeLessThanOrEqual(5);
  });

  it('readAfterTranscript achieves 0-byte idle polls while preserving append, rewrite, and hasMore semantics', async () => {
    const { contribution, baseReq, sessionsDir } = await setupAuggiePerf(1, 80, 1000);
    const id = 'session-000';
    const path = join(sessionsDir, `${id}.json`);

    const initial = await contribution.pageTranscript({ ...baseReq, remoteSessionId: id, direction: 'older', maxItems: 10 });
    expect(initial.ok).toBe(true);
    if (!initial.ok || !initial.value.tailCursor) throw new Error('Expected initial page');

    // 1. Idle poll: 0 readFile calls, 0 bytes read!
    counters.reset();
    const t0 = performance.now();
    const idle = await contribution.readAfterTranscript({ ...baseReq, remoteSessionId: id, cursor: initial.value.tailCursor });
    const idleMs = performance.now() - t0;
    expect(idle).toMatchObject({ ok: true, value: { outcome: 'already_current' } });
    console.info(JSON.stringify({ metric: 'auggie.readAfter.idle', readFileCalls: counters.readFileCalls, readFileBytes: counters.readFileBytes, createHashCalls: counters.createHashCalls, elapsedMs: +idleMs.toFixed(2) }));
    expect(counters.readFileCalls).toBe(0);
    expect(counters.readFileBytes).toBe(0);

    // 2. Append 2 exchanges, read with maxItems=1 (hasMore: true), then read remainder with unchanged file
    const existing = JSON.parse(await fsPromises.readFile(path, 'utf8'));
    const nextTexts = Array.from({ length: 82 }, (_, i) => i < 80 ? `auggie-${id}-${i} ${'c'.repeat(1000)}` : `appended-${i}`);
    const updated = buildAuggieNativeSession(nextTexts);
    updated.sessionId = id;
    await fsPromises.writeFile(path, JSON.stringify(updated));

    const adv1 = await contribution.readAfterTranscript({ ...baseReq, remoteSessionId: id, cursor: initial.value.tailCursor, maxItems: 1 });
    expect(adv1).toMatchObject({ ok: true, value: { outcome: 'advanced', hasMore: true } });
    if (!adv1.ok || adv1.value.outcome !== 'advanced') throw new Error('Expected advanced');

    const adv2 = await contribution.readAfterTranscript({ ...baseReq, remoteSessionId: id, cursor: adv1.value.nextCursor, maxItems: 10 });
    expect(adv2).toMatchObject({ ok: true, value: { outcome: 'advanced', hasMore: false } });
    if (!adv2.ok || adv2.value.outcome !== 'advanced') throw new Error('Expected second advanced');
    expect(JSON.stringify(adv2.value.items)).toContain('appended-81');

    // 3. Subsequent idle poll -> 0 readFile calls!
    counters.reset();
    const idle2 = await contribution.readAfterTranscript({ ...baseReq, remoteSessionId: id, cursor: adv2.value.nextCursor });
    expect(idle2).toMatchObject({ ok: true, value: { outcome: 'already_current' } });
    expect(counters.readFileCalls).toBe(0);

    // 4. Rewrite -> source_replaced
    const replaced = buildAuggieNativeSession(['rewritten history']);
    replaced.sessionId = id;
    await fsPromises.writeFile(path, JSON.stringify(replaced));
    expect(await contribution.readAfterTranscript({ ...baseReq, remoteSessionId: id, cursor: adv2.value.nextCursor }))
      .toMatchObject({ ok: true, value: { outcome: 'source_replaced' } });
    expect(existing.sessionId).toBe(id);
  });

  it('pageTranscript sizes byte budgets in O(P) without O(P*N) shrink fingerprint loops', async () => {
    const { contribution, baseReq } = await setupAuggiePerf(1, 80, 600);
    const id = 'session-000';

    counters.reset();
    const t0 = performance.now();
    const page = await contribution.pageTranscript({ ...baseReq, remoteSessionId: id, direction: 'older', maxItems: 100, maxSerializedBytes: 16_000 });
    const elapsedMs = performance.now() - t0;

    expect(page.ok).toBe(true);
    if (!page.ok) throw new Error(page.code);
    expect(page.value.hasMore).toBe(true);
    expect(page.value.items.length).toBeGreaterThan(5);
    expect(page.value.items.length).toBeLessThan(35);
    expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThanOrEqual(16_000);
    console.info(JSON.stringify({ metric: 'auggie.pageTranscript.shrink', itemsReturned: page.value.items.length, createHashCalls: counters.createHashCalls, elapsedMs: +elapsedMs.toFixed(2) }));
    // Previously ~80 shrink iterations × 4 createHash calls = 320+ createHash calls!
    expect(counters.createHashCalls).toBeLessThanOrEqual(10);
  });
});
