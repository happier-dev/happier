import { appendFile, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentExternalSessionsInvocation } from '@happier-dev/plugin-sdk/sessions/external';
import { kimiAnswer, kimiMetadata, kimiUser, kimiWire, writeKimiFixture } from './__fixtures__/kimiCode.test-support.js';

const counters = vi.hoisted(() => ({
  readFileCalls: 0,
  readFileBySuffix: new Map<string, number>(),
  openReadBytes: 0,
  wireBytesRead: 0,
  createHashCalls: 0,
  reset() {
    this.readFileCalls = 0;
    this.readFileBySuffix.clear();
    this.openReadBytes = 0;
    this.wireBytesRead = 0;
    this.createHashCalls = 0;
  },
}));

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    readFile: async (...args: Parameters<typeof actual.readFile>) => {
      const path = String(args[0]);
      counters.readFileCalls += 1;
      for (const suffix of ['state.json', 'wire.jsonl', 'session_index.jsonl']) {
        if (path.endsWith(suffix)) {
          counters.readFileBySuffix.set(suffix, (counters.readFileBySuffix.get(suffix) ?? 0) + 1);
        }
      }
      const res = await actual.readFile(...args);
      if (path.endsWith('wire.jsonl')) {
        counters.wireBytesRead += typeof res === 'string' ? Buffer.byteLength(res) : res.byteLength;
      }
      return res;
    },
    open: async (...args: Parameters<typeof actual.open>) => {
      const path = String(args[0]);
      const handle = await actual.open(...args);
      const origRead = handle.read.bind(handle);
      handle.read = (async (...readArgs: unknown[]) => {
        const res = await (origRead as (...a: unknown[]) => Promise<{ bytesRead: number }>)(...readArgs);
        counters.openReadBytes += res.bytesRead;
        if (path.endsWith('wire.jsonl')) {
          counters.wireBytesRead += res.bytesRead;
        }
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

const { kimiExternalSessionsContribution: reader } = await import('./contribution.js');

const dirs: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await Promise.all(dirs.splice(0).map(path => rm(path, { recursive: true, force: true })));
});

const unavailable = async (): Promise<never> => { throw new Error('Read-only history must not start a process'); };

function makeInvocation(matchingPaths?: readonly string[]): AgentExternalSessionsInvocation {
  return {
    signal: new AbortController().signal,
    exec: {} as AgentExternalSessionsInvocation['exec'],
    managedEndpointRead: unavailable,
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

describe('kimi externalSessions performance contracts', () => {
  it('avoids full-store scan in findKimiSession, prefilters content search, and avoids full-file/O(K*N) work in paging & tailing', async () => {
    const home = await mkdtemp(join(tmpdir(), 'happier-kimi-perf-'));
    dirs.push(home);
    vi.stubEnv('KIMI_CODE_HOME', home);

    // Build 60 sessions across 6 workDirs
    const wirePaths: string[] = [];
    for (let i = 0; i < 60; i++) {
      const wd = `wd_${i % 6}`;
      const id = `session_${String(i).padStart(3, '0')}`;
      const sessionDir = join(home, 'sessions', wd, id);
      const agentDir = join(sessionDir, 'agents', 'main');
      await mkdir(agentDir, { recursive: true });
      await writeFile(join(sessionDir, 'state.json'), JSON.stringify({
        title: `Session ${i}`,
        createdAt: 1790000000000 + i * 1000,
        updatedAt: 1790000001000 + i * 1000,
        agents: { main: { type: 'main' } },
      }));
      const wirePath = join(agentDir, 'wire.jsonl');
      const text = i === 42 ? 'needle-in-kimi-haystack café 日本語' : `ordinary message ${i} ${'x'.repeat(300)}`;
      await writeFile(wirePath, kimiWire([kimiMetadata, kimiUser(text), ...kimiAnswer(`reply ${i}`, `step-${i}`)]));
      wirePaths.push(await realpath(wirePath));
    }

    // Also build a large 400-record session (~180KB)
    const large = await writeKimiFixture(home, 'session_large');
    const largeRecords = [
      kimiMetadata,
      ...Array.from({ length: 200 }, (_, i) => [
        kimiUser(`user turn ${i} café 日本語 ${'a'.repeat(350)}`),
        ...kimiAnswer(`assistant turn ${i} ${'b'.repeat(350)}`, `step-${i}`),
      ]).flat(),
    ];
    await writeFile(large.wirePath, kimiWire(largeRecords));
    const source = { kind: 'kimiCodeHome' as const };
    const baseReq = { ...makeInvocation(), source, maxItems: 50, maxSerializedBytes: 512_000 };

    // 1. findKimiSession via pageTranscript should NOT scan all 60 sibling state.json files
    counters.reset();
    const tFind0 = performance.now();
    const initialPage = await reader.pageTranscript({ ...baseReq, remoteSessionId: 'session_large', direction: 'older', maxItems: 20 });
    const tFindMs = performance.now() - tFind0;
    expect(initialPage.ok).toBe(true);
    if (!initialPage.ok) return;
    const findStateReads = counters.readFileBySuffix.get('state.json') ?? 0;

    // 2. Content search with ripgrep prefilter should read ONLY the 1 matching wire.jsonl
    counters.reset();
    const tSearch0 = performance.now();
    const searched = await reader.listCandidates({
      ...makeInvocation([wirePaths[42]!]),
      source,
      searchTarget: 'content',
      searchTerm: 'needle-in-kimi-haystack',
      maxItems: 10,
      maxSerializedBytes: 512_000,
    });
    const tSearchMs = performance.now() - tSearch0;
    expect(searched.ok).toBe(true);
    if (searched.ok) {
      expect(searched.value.candidates.map(c => c.remoteSessionId)).toEqual(['session_042']);
      expect(searched.value.contentCoverage).toBe('complete');
    }
    const searchWireReads = counters.readFileBySuffix.get('wire.jsonl') ?? 0;

    // 3. Idle readAfterTranscript should read 0 bytes of wire.jsonl and do 0 transcript SHA-256
    counters.reset();
    const tIdle0 = performance.now();
    const idle = await reader.readAfterTranscript({
      ...baseReq,
      remoteSessionId: 'session_large',
      cursor: initialPage.value.tailCursor!,
    });
    const tIdleMs = performance.now() - tIdle0;
    expect(idle).toEqual({ ok: true, value: { outcome: 'already_current' } });
    const idleWireBytes = counters.wireBytesRead;

    const cursor: Record<string, unknown> = JSON.parse(Buffer.from(initialPage.value.tailCursor!, 'base64url').toString('utf8'));
    const invalidCursor = Buffer.from(JSON.stringify({ ...cursor, lastRecordWitness: null })).toString('base64url');
    const expired = await reader.readAfterTranscript({
      ...baseReq,
      remoteSessionId: 'session_large',
      cursor: invalidCursor,
    });
    expect(expired).toEqual({ ok: true, value: { outcome: 'gap_or_cursor_expired' } });

    // 4. Incremental append readAfterTranscript should read ONLY witness + delta (<< full 180KB file)
    await appendFile(large.wirePath, kimiWire([kimiUser('appended café 日本語'), ...kimiAnswer('appended reply', 'step-append')]));
    counters.reset();
    const tAppend0 = performance.now();
    const appended = await reader.readAfterTranscript({
      ...baseReq,
      remoteSessionId: 'session_large',
      cursor: initialPage.value.tailCursor!,
    });
    const tAppendMs = performance.now() - tAppend0;
    const appendWireBytes = counters.wireBytesRead;
    expect(appended.ok).toBe(true);
    if (appended.ok) {
      expect(appended.value.outcome).toBe('advanced');
      if (appended.value.outcome === 'advanced') {
        expect(appended.value.items).toHaveLength(2);
        // Verify undo after incremental cursor still triggers source_replaced
        await appendFile(large.wirePath, kimiWire([{ type: 'context.undo', count: 1 }]));
        const undone = await reader.readAfterTranscript({
          ...baseReq,
          remoteSessionId: 'session_large',
          cursor: appended.value.nextCursor,
        });
        expect(undone).toEqual({ ok: true, value: { outcome: 'source_replaced' } });
      }
    }

    // 5. Byte-budget trim loop should be O(P) not O(K*N) SHA-256
    counters.reset();
    const tTrim0 = performance.now();
    const trimmed = await reader.pageTranscript({
      ...baseReq,
      remoteSessionId: 'session_large',
      direction: 'older',
      maxItems: 200,
      maxSerializedBytes: 12_000,
    });
    const tTrimMs = performance.now() - tTrim0;
    expect(trimmed.ok).toBe(true);
    if (trimmed.ok) {
      expect(Buffer.byteLength(JSON.stringify(trimmed))).toBeLessThanOrEqual(12_000);
      expect(trimmed.value.items.length).toBeGreaterThan(5);
      expect(trimmed.value.items.length).toBeLessThan(200);
    }
    const trimHashes = counters.createHashCalls;

    console.log(JSON.stringify({
      provider: 'kimi',
      findStateReads, tFindMs: Math.round(tFindMs * 10) / 10,
      searchWireReads, tSearchMs: Math.round(tSearchMs * 10) / 10,
      idleWireBytes, tIdleMs: Math.round(tIdleMs * 10) / 10,
      appendWireBytes, tAppendMs: Math.round(tAppendMs * 10) / 10,
      trimHashes, tTrimMs: Math.round(tTrimMs * 10) / 10,
    }));

    expect(findStateReads).toBeLessThanOrEqual(2);
    expect(searchWireReads).toBeLessThanOrEqual(2);
    expect(idleWireBytes).toBe(0);
    expect(appendWireBytes).toBeLessThan(8_192);
    expect(trimHashes).toBeLessThanOrEqual(25);
  });
});
