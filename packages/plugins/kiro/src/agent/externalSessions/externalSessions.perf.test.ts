import { appendFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentExternalSessionsInvocation } from '@happier-dev/plugin-sdk/sessions/external';
import { createKiroChatV1Fixture } from './__fixtures__/kiroChatV1.test-support.js';

const counters = vi.hoisted(() => ({
  metaReads: 0,
  jsonlBytesRead: 0,
  jsonlOpenCount: 0,
  createHashCalls: 0,
  reset() {
    this.metaReads = 0;
    this.jsonlBytesRead = 0;
    this.jsonlOpenCount = 0;
    this.createHashCalls = 0;
  },
}));

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    readFile: async (...args: Parameters<typeof actual.readFile>) => {
      const path = String(args[0]);
      if (path.endsWith('.json')) counters.metaReads += 1;
      const res = await actual.readFile(...args);
      if (path.endsWith('.jsonl')) {
        counters.jsonlBytesRead += typeof res === 'string' ? Buffer.byteLength(res) : res.byteLength;
      }
      return res;
    },
    open: async (...args: Parameters<typeof actual.open>) => {
      const path = String(args[0]);
      if (path.endsWith('.jsonl')) counters.jsonlOpenCount += 1;
      const handle = await actual.open(...args);
      const origRead = handle.read.bind(handle);
      handle.read = (async (...readArgs: unknown[]) => {
        const res = await (origRead as (...a: unknown[]) => Promise<{ bytesRead: number }>)(...readArgs);
        if (path.endsWith('.jsonl')) counters.jsonlBytesRead += res.bytesRead;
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

const { createKiroExternalSessionsContribution } = await import('./contribution.js');

const roots: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});

function makeInvocation(matchingPaths?: readonly string[]): AgentExternalSessionsInvocation {
  return {
    signal: new AbortController().signal,
    managedEndpointRead: async () => { throw new Error('No endpoint'); },
    exec: {} as AgentExternalSessionsInvocation['exec'],
    ripgrep: {
      run: async ({ paths }) => {
        if (!matchingPaths) {
          return { exitCode: 0, stdout: paths.join('\0') + '\0', stderr: '', stdoutTruncated: true };
        }
        const matched = matchingPaths.filter(p => paths.some(arg => p === arg || p.startsWith(arg)));
        return {
          exitCode: matched.length > 0 ? 0 : 1,
          stdout: matched.length > 0 ? matched.join('\0') + '\0' : '',
          stderr: '',
          stdoutTruncated: false,
        };
      },
    },
  };
}

describe('kiro externalSessions performance contracts', () => {
  it('prefilters content search without duplicate meta reads, uses bounded backward paging, 0-byte idle poll, incremental append, and O(P) trimming', async () => {
    const home = await mkdtemp(join(tmpdir(), 'happier-kiro-perf-'));
    roots.push(home);

    const sessionCount = 50;
    const fixtures = [];
    for (let i = 0; i < sessionCount; i++) {
      const hex = i.toString(16).padStart(12, '0');
      const sessionId = `11111111-1111-4111-8111-${hex}`;
      const f = await createKiroChatV1Fixture({
        home,
        sessionId,
        prompt: i === 25 ? 'kiro-perf-needle café 日本語' : `ordinary prompt ${i} ${'x'.repeat(200)}`,
      });
      fixtures.push(f);
    }

    // Create one large ~300KB transcript (600 lines)
    const largeId = '22222222-2222-4222-8222-222222222222';
    const large = await createKiroChatV1Fixture({ home, sessionId: largeId });
    const lines: string[] = [];
    for (let i = 0; i < 300; i++) {
      lines.push(JSON.stringify({ version: 'v1', kind: 'Prompt', data: { content: [{ kind: 'text', data: `prompt ${i} café 日本語 ${'p'.repeat(400)}` }] } }));
      lines.push(JSON.stringify({ version: 'v1', kind: 'AssistantMessage', data: { content: [{ kind: 'text', data: `answer ${i} ${'a'.repeat(400)}` }] } }));
    }
    await writeFile(large.transcriptPath, lines.join('\n') + '\n');

    const contribution = createKiroExternalSessionsContribution({ env: { KIRO_HOME: home } });
    const resolved = await contribution.resolveSource({ ...makeInvocation(), source: { kind: 'kiroChatStore' } });
    expect(resolved.ok).toBe(true);
    if (!resolved.ok) return;
    const source = resolved.value.source;

    // 1. Content search prefilter + no duplicate metadata reads
    counters.reset();
    const tSearch0 = performance.now();
    const searched = await contribution.listCandidates({
      ...makeInvocation([fixtures[25]!.transcriptPath]),
      source,
      searchTarget: 'content',
      searchTerm: 'kiro-perf-needle',
      maxItems: 10,
      maxSerializedBytes: 512_000,
    });
    const tSearchMs = performance.now() - tSearch0;
    expect(searched.ok).toBe(true);
    if (searched.ok) {
      expect(searched.value.candidates.map(c => c.remoteSessionId)).toEqual([fixtures[25]!.sessionId]);
      expect(searched.value.contentCoverage).toBe('complete');
    }
    const searchMetaReads = counters.metaReads;
    const searchJsonlOpens = counters.jsonlOpenCount;

    // 2. Backward pageTranscript on ~300KB file should read only a bounded tail window
    counters.reset();
    const tPage0 = performance.now();
    const page1 = await contribution.pageTranscript({
      ...makeInvocation(),
      source,
      remoteSessionId: largeId,
      direction: 'older',
      maxItems: 10,
      maxSerializedBytes: 512_000,
    });
    const tPageMs = performance.now() - tPage0;
    expect(page1.ok).toBe(true);
    if (!page1.ok) return;
    expect(page1.value.items).toHaveLength(10);
    expect(page1.value.hasMore).toBe(true);
    const page1Bytes = counters.jsonlBytesRead;

    // Next older page should also be bounded and strictly older
    const page2 = await contribution.pageTranscript({
      ...makeInvocation(),
      source,
      remoteSessionId: largeId,
      direction: 'older',
      cursor: page1.value.nextCursor!,
      maxItems: 10,
      maxSerializedBytes: 512_000,
    });
    expect(page2.ok).toBe(true);
    if (page2.ok) {
      expect(page2.value.items).toHaveLength(10);
      expect(page2.value.items.at(-1)?.id).not.toBe(page1.value.items[0]?.id);
    }

    // 3. Idle readAfterTranscript should read 0 bytes of .jsonl
    counters.reset();
    const tIdle0 = performance.now();
    const idle = await contribution.readAfterTranscript({
      ...makeInvocation(),
      source,
      remoteSessionId: largeId,
      cursor: page1.value.tailCursor!,
      maxItems: 20,
      maxSerializedBytes: 512_000,
    });
    const tIdleMs = performance.now() - tIdle0;
    expect(idle).toEqual({ ok: true, value: { outcome: 'already_current' } });
    const idleJsonlBytes = counters.jsonlBytesRead;

    // 4. Incremental append readAfterTranscript should read only witness + appended bytes
    await appendFile(large.transcriptPath, JSON.stringify({
      version: 'v1', kind: 'Prompt', data: { content: [{ kind: 'text', data: 'appended kiro café 日本語' }] },
    }) + '\n');
    counters.reset();
    const tAppend0 = performance.now();
    const appended = await contribution.readAfterTranscript({
      ...makeInvocation(),
      source,
      remoteSessionId: largeId,
      cursor: page1.value.tailCursor!,
      maxItems: 20,
      maxSerializedBytes: 512_000,
    });
    const tAppendMs = performance.now() - tAppend0;
    expect(appended.ok).toBe(true);
    if (appended.ok) {
      expect(appended.value.outcome).toBe('advanced');
      if (appended.value.outcome === 'advanced') {
        expect(appended.value.items).toHaveLength(1);
      }
    }
    const appendJsonlBytes = counters.jsonlBytesRead;

    // 5. Byte-budget trim loop should not re-hash O(K*N)
    counters.reset();
    const tTrim0 = performance.now();
    const trimmed = await contribution.pageTranscript({
      ...makeInvocation(),
      source,
      remoteSessionId: largeId,
      direction: 'older',
      maxItems: 200,
      maxSerializedBytes: 12_000,
    });
    const tTrimMs = performance.now() - tTrim0;
    expect(trimmed.ok).toBe(true);
    if (trimmed.ok) {
      expect(Buffer.byteLength(JSON.stringify(trimmed))).toBeLessThanOrEqual(12_000);
      expect(trimmed.value.items.length).toBeGreaterThan(5);
    }
    const trimHashes = counters.createHashCalls;

    console.log(JSON.stringify({
      provider: 'kiro',
      searchMetaReads, searchJsonlOpens, tSearchMs: Math.round(tSearchMs * 10) / 10,
      page1Bytes, tPageMs: Math.round(tPageMs * 10) / 10,
      idleJsonlBytes, tIdleMs: Math.round(tIdleMs * 10) / 10,
      appendJsonlBytes, tAppendMs: Math.round(tAppendMs * 10) / 10,
      trimHashes, tTrimMs: Math.round(tTrimMs * 10) / 10,
    }));

    expect(searchMetaReads).toBeLessThanOrEqual(sessionCount + 1);
    expect(searchJsonlOpens).toBeLessThanOrEqual(2);
    expect(page1Bytes).toBeLessThan(96_000);
    expect(idleJsonlBytes).toBe(0);
    expect(appendJsonlBytes).toBeLessThan(8_192);
    expect(trimHashes).toBeLessThanOrEqual(25);
  });
});
