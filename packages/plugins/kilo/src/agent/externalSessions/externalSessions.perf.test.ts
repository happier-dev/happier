import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentExternalSessionsInvocation } from '@happier-dev/plugin-sdk/sessions/external';

const counters = vi.hoisted(() => ({
  msgPartReads: 0,
  realpathCalls: 0,
  createHashCalls: 0,
  reset() {
    this.msgPartReads = 0;
    this.realpathCalls = 0;
    this.createHashCalls = 0;
  },
}));

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    readFile: async (...args: Parameters<typeof actual.readFile>) => {
      const path = String(args[0]);
      if (path.includes('/message/') || path.includes('/part/')) {
        counters.msgPartReads += 1;
      }
      return actual.readFile(...args);
    },
    realpath: async (...args: Parameters<typeof actual.realpath>) => {
      counters.realpathCalls += 1;
      return actual.realpath(...args);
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

const { createKiloExternalSessionsContribution } = await import('./contribution.js');

const roots: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});

async function put(path: string, value: unknown) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, JSON.stringify(value));
}

function makeInvocation(matchingPaths?: readonly string[]): AgentExternalSessionsInvocation & { maxSerializedBytes: number } {
  return {
    signal: new AbortController().signal,
    maxSerializedBytes: 1_048_576,
    managedEndpointRead: async () => { throw new Error('No vendor server'); },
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

describe('kilo externalSessions performance contracts', () => {
  it('prefilters content search, avoids reading off-page messages, 0-readFile idle poll, incremental append, and O(P) trimming', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-kilo-perf-'));
    roots.push(root);

    // 30 small sessions
    let needlePartPath = '';
    for (let s = 0; s < 30; s++) {
      const sid = `ses_${String(s).padStart(3, '0')}`;
      const proj = `proj_${s % 4}`;
      await put(join(root, 'session', proj, `${sid}.json`), {
        id: sid, version: '1.0.25', title: `Session ${s}`, directory: '/repo',
        time: { created: 1790000000000 + s * 1000, updated: 1790000001000 + s * 1000 },
      });
      const mid = `msg_${sid}_001`;
      await put(join(root, 'message', sid, `${mid}.json`), {
        id: mid, sessionID: sid, role: 'user', time: { created: 1790000000000 + s * 1000 },
      });
      const pid = `prt_${sid}_001`;
      const ppath = join(root, 'part', mid, `${pid}.json`);
      if (s === 17) needlePartPath = ppath;
      await put(ppath, {
        id: pid, sessionID: sid, messageID: mid, type: 'text',
        text: s === 17 ? 'kilo-perf-needle café 日本語' : `ordinary text ${s}`,
      });
    }

    // One large session with 150 messages x 2 parts = 450 files
    const largeId = 'ses_large';
    await put(join(root, 'session', 'proj_large', `${largeId}.json`), {
      id: largeId, version: '1.0.25', title: 'Large Session', directory: '/repo',
      time: { created: 1790000000000, updated: 1790000200000 },
    });
    for (let m = 0; m < 150; m++) {
      const mid = `msg_${String(m).padStart(4, '0')}`;
      const isAssistant = m % 2 === 1;
      await put(join(root, 'message', largeId, `${mid}.json`), {
        id: mid, sessionID: largeId, role: isAssistant ? 'assistant' : 'user',
        time: { created: 1790000000000 + m * 1000 },
      });
      await put(join(root, 'part', mid, 'prt_01.json'), {
        id: 'prt_01', sessionID: largeId, messageID: mid, type: 'text',
        text: `message ${m} café 日本語 ${'x'.repeat(200)}`,
      });
      if (isAssistant) {
        await put(join(root, 'part', mid, 'prt_02.json'), {
          id: 'prt_02', sessionID: largeId, messageID: mid, type: 'tool',
          callID: `call_${m}`, tool: 'bash',
          state: { status: 'completed', input: { cmd: 'ls' }, output: `out ${m}` },
        });
      }
    }

    const reader = createKiloExternalSessionsContribution({});
    const source = { kind: 'kiloStorage' as const, storageRoot: root };

    // 1. Content search prefilter: should only read parts of the 1 matching session
    counters.reset();
    const tSearch0 = performance.now();
    const searched = await reader.listCandidates({
      ...makeInvocation([needlePartPath]),
      source,
      searchTarget: 'content',
      searchTerm: 'kilo-perf-needle',
      maxItems: 10,
    });
    const tSearchMs = performance.now() - tSearch0;
    expect(searched.ok).toBe(true);
    if (searched.ok) {
      expect(searched.value.candidates.map(c => c.remoteSessionId)).toEqual(['ses_017']);
      expect(searched.value.contentCoverage).toBe('complete');
    }
    const searchMsgPartReads = counters.msgPartReads;

    // 2. Bounded backward pageTranscript on 150-message session: never read off-page messages!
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
    const page1MsgPartReads = counters.msgPartReads;
    const page1Realpaths = counters.realpathCalls;

    // 3. Idle readAfterTranscript: 0 message/part readFiles!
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
    const idleMsgPartReads = counters.msgPartReads;

    // 4. Incremental append readAfterTranscript: read ONLY new message/part files!
    await put(join(root, 'message', largeId, 'msg_0150.json'), {
      id: 'msg_0150', sessionID: largeId, role: 'user', time: { created: 1790000300000 },
    });
    await put(join(root, 'part', 'msg_0150', 'prt_01.json'), {
      id: 'prt_01', sessionID: largeId, messageID: 'msg_0150', type: 'text',
      text: 'appended kilo message café 日本語',
    });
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
        expect(appended.value.items[0]?.id).toBe('prt_01');
      }
    }
    const appendMsgPartReads = counters.msgPartReads;

    // 5. Byte-budget trim loop: O(P) instead of O(K*N) SHA-256
    counters.reset();
    const tTrim0 = performance.now();
    const trimmed = await reader.pageTranscript({
      ...makeInvocation(),
      source,
      remoteSessionId: largeId,
      direction: 'older',
      maxItems: 100,
      maxSerializedBytes: 6_000,
    });
    const tTrimMs = performance.now() - tTrim0;
    expect(trimmed.ok).toBe(true);
    if (trimmed.ok) {
      expect(Buffer.byteLength(JSON.stringify(trimmed))).toBeLessThanOrEqual(6_000);
      expect(trimmed.value.items.length).toBeGreaterThan(3);
    }
    const trimHashes = counters.createHashCalls;

    console.log(JSON.stringify({
      provider: 'kilo',
      searchMsgPartReads, tSearchMs: Math.round(tSearchMs * 10) / 10,
      page1MsgPartReads, page1Realpaths, tPageMs: Math.round(tPageMs * 10) / 10,
      idleMsgPartReads, tIdleMs: Math.round(tIdleMs * 10) / 10,
      appendMsgPartReads, tAppendMs: Math.round(tAppendMs * 10) / 10,
      trimHashes, tTrimMs: Math.round(tTrimMs * 10) / 10,
    }));

    expect(searchMsgPartReads).toBeLessThanOrEqual(8);
    expect(page1MsgPartReads).toBeLessThanOrEqual(60);
    expect(idleMsgPartReads).toBe(0);
    expect(appendMsgPartReads).toBeLessThanOrEqual(6);
    expect(trimHashes).toBeLessThanOrEqual(20);
  });
});
