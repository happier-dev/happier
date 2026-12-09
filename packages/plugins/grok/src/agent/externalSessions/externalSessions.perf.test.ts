import { appendFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentExternalSessionsInvocation } from '@happier-dev/plugin-sdk/sessions/external';
import { createGrokNativeHistoryFixture } from './__fixtures__/grokNative.test-support.js';

const counters = vi.hoisted(() => ({
  realpathCalls: 0,
  readdirCalls: 0,
  historyBytesRead: 0,
  historyOpenCount: 0,
  reset() {
    this.realpathCalls = 0;
    this.readdirCalls = 0;
    this.historyBytesRead = 0;
    this.historyOpenCount = 0;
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
    open: async (...args: Parameters<typeof actual.open>) => {
      const path = String(args[0]);
      if (path.endsWith('chat_history.jsonl')) counters.historyOpenCount += 1;
      const handle = await actual.open(...args);
      const origRead = handle.read.bind(handle);
      handle.read = (async (...readArgs: unknown[]) => {
        const res = await (origRead as (...a: unknown[]) => Promise<{ bytesRead: number }>)(...readArgs);
        if (path.endsWith('chat_history.jsonl')) counters.historyBytesRead += res.bytesRead;
        return res;
      }) as typeof handle.read;
      return handle;
    },
  };
});

const { createGrokExternalSessionsContribution } = await import('./contribution.js');

const roots: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await Promise.all(roots.splice(0).map(path => rm(path, { recursive: true, force: true })));
});

function makeInvocation(matchingPaths?: readonly string[]): AgentExternalSessionsInvocation & { maxSerializedBytes: number } {
  return {
    signal: new AbortController().signal,
    maxSerializedBytes: 1_048_576,
    exec: {} as AgentExternalSessionsInvocation['exec'],
    managedEndpointRead: async () => { throw new Error('No vendor server'); },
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

describe('grok externalSessions performance contracts', () => {
  it('direct-probes findGrokSession, prefilters content search, bounds backward paging, 0-byte idle poll, incremental append, and O(M) page build', async () => {
    const home = await mkdtemp(join(tmpdir(), 'happier-grok-perf-'));
    roots.push(home);
    const grokHome = join(home, '.grok');
    const env = { HOME: home, USERPROFILE: home, GROK_HOME: grokHome };

    // Build 50 sessions across 1 group + 1 large ~300KB session
    const fixtures = [];
    for (let i = 0; i < 50; i++) {
      const id = `11111111-1111-4111-8111-${i.toString(16).padStart(12, '0')}`;
      const f = await createGrokNativeHistoryFixture(home, id);
      if (i === 30) {
        await f.writeRecords([
          { type: 'user', content: 'grok-perf-needle café 日本語', timestamp: '2026-10-01T10:01:00Z' },
        ]);
      }
      fixtures.push(f);
    }

    const largeId = '22222222-2222-4222-8222-222222222222';
    const large = await createGrokNativeHistoryFixture(home, largeId);
    const lines: string[] = [];
    for (let i = 0; i < 600; i++) {
      lines.push(JSON.stringify({
        type: i % 2 === 0 ? 'user' : 'assistant',
        content: `grok msg ${i} café 日本語 ${'g'.repeat(420)}`,
        timestamp: '2026-10-01T10:01:00Z',
      }));
    }
    await writeFile(large.historyPath, lines.join('\n') + '\n');

    const reader = createGrokExternalSessionsContribution(() => env);
    const source = { kind: 'grokHome' as const };

    // 1. findGrokSession + bounded backward pageTranscript on ~300KB file
    counters.reset();
    const tPage0 = performance.now();
    const page1 = await reader.pageTranscript({
      ...makeInvocation(),
      source,
      remoteSessionId: largeId,
      direction: 'older',
      maxItems: 10,
    });
    const tPageMs = performance.now() - tPage0;
    expect(page1.ok).toBe(true);
    if (!page1.ok) return;
    expect(page1.value.items).toHaveLength(10);
    expect(page1.value.hasMore).toBe(true);
    const page1Realpaths = counters.realpathCalls;
    const page1Readdirs = counters.readdirCalls;
    const page1HistoryBytes = counters.historyBytesRead;

    // 2. Content search prefilter: should only open 1 chat_history.jsonl
    counters.reset();
    const tSearch0 = performance.now();
    const searched = await reader.listCandidates({
      ...makeInvocation([fixtures[30]!.historyPath]),
      source,
      searchTarget: 'content',
      searchTerm: 'grok-perf-needle',
      maxItems: 10,
    });
    const tSearchMs = performance.now() - tSearch0;
    expect(searched.ok).toBe(true);
    if (searched.ok) {
      expect(searched.value.candidates.map(c => c.remoteSessionId)).toEqual([fixtures[30]!.id]);
      expect(searched.value.contentCoverage).toBe('complete');
    }
    const searchHistoryOpens = counters.historyOpenCount;

    // 3. Idle readAfterTranscript: 0 bytes read from chat_history.jsonl!
    counters.reset();
    const tIdle0 = performance.now();
    const idle = await reader.readAfterTranscript({
      ...makeInvocation(),
      source,
      remoteSessionId: largeId,
      cursor: page1.value.tailCursor!,
      maxItems: 20,
    });
    const tIdleMs = performance.now() - tIdle0;
    expect(idle).toEqual({ ok: true, value: { outcome: 'already_current' } });
    const idleHistoryBytes = counters.historyBytesRead;

    // 4. Incremental append readAfterTranscript: read only witness + delta!
    await appendFile(large.historyPath, JSON.stringify({
      type: 'assistant', content: 'appended grok café 日本語', timestamp: '2026-10-01T10:02:00Z',
    }) + '\n');
    counters.reset();
    const tAppend0 = performance.now();
    const appended = await reader.readAfterTranscript({
      ...makeInvocation(),
      source,
      remoteSessionId: largeId,
      cursor: page1.value.tailCursor!,
      maxItems: 20,
    });
    const tAppendMs = performance.now() - tAppend0;
    expect(appended.ok).toBe(true);
    if (appended.ok) {
      expect(appended.value.outcome).toBe('advanced');
      if (appended.value.outcome === 'advanced') {
        expect(appended.value.items).toHaveLength(1);
      }
    }
    const appendHistoryBytes = counters.historyBytesRead;

    // 5. O(M) page build (not O(M^2) JSON.stringify)
    const stringifySpy = vi.spyOn(JSON, 'stringify');
    const tBuild0 = performance.now();
    const bigPage = await reader.pageTranscript({
      ...makeInvocation(),
      source,
      remoteSessionId: largeId,
      direction: 'older',
      maxItems: 100,
    });
    const tBuildMs = performance.now() - tBuild0;
    expect(bigPage.ok).toBe(true);
    const fullPageStringifies = stringifySpy.mock.calls.filter(([arg]) => {
      const rec = arg && typeof arg === 'object' ? arg as Record<string, unknown> : null;
      const val = rec?.value && typeof rec.value === 'object' ? rec.value as Record<string, unknown> : null;
      return rec?.ok === true && Array.isArray(val?.items) && val.items.length > 1;
    }).length;
    stringifySpy.mockRestore();

    console.log(JSON.stringify({
      provider: 'grok',
      page1Realpaths, page1Readdirs, page1HistoryBytes, tPageMs: Math.round(tPageMs * 10) / 10,
      searchHistoryOpens, tSearchMs: Math.round(tSearchMs * 10) / 10,
      idleHistoryBytes, tIdleMs: Math.round(tIdleMs * 10) / 10,
      appendHistoryBytes, tAppendMs: Math.round(tAppendMs * 10) / 10,
      fullPageStringifies, tBuildMs: Math.round(tBuildMs * 10) / 10,
    }));

    expect(page1Realpaths).toBeLessThanOrEqual(8);
    expect(page1Readdirs).toBeLessThanOrEqual(2);
    expect(page1HistoryBytes).toBeLessThan(96_000);
    expect(searchHistoryOpens).toBeLessThanOrEqual(2);
    expect(idleHistoryBytes).toBe(0);
    expect(appendHistoryBytes).toBeLessThan(8_192);
    expect(fullPageStringifies).toBeLessThanOrEqual(5);
  });
});
