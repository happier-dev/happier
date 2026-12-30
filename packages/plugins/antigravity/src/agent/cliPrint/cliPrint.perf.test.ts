import { appendFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

const fsMetrics = vi.hoisted(() => ({
  recording: false,
  openCalls: 0,
  readFileCalls: 0,
  statCalls: 0,
  lstatCalls: 0,
  realpathCalls: 0,
  readBytes: 0,
  inFlightLstat: 0,
  maxLstatConcurrency: 0,
  delayLstatMs: 0,
  activeFiles: 0,
  peakFiles: 0,
  delayReadMs: 0,
}));

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  const delay = (ms: number) => ms > 0 ? new Promise<void>((resolve) => setTimeout(resolve, ms)) : Promise.resolve();
  return {
    ...actual,
    default: actual,
    open: (async (...args: Parameters<typeof actual.open>) => {
      if (fsMetrics.recording) fsMetrics.openCalls += 1;
      const handle = await actual.open(...args);
      if (fsMetrics.recording) {
        fsMetrics.activeFiles += 1;
        fsMetrics.peakFiles = Math.max(fsMetrics.peakFiles, fsMetrics.activeFiles);
        const close = handle.close.bind(handle);
        handle.close = async () => {
          try { await close(); } finally { fsMetrics.activeFiles -= 1; }
        };
      }
      const origRead = handle.read.bind(handle);
      handle.read = (async (...readArgs: Parameters<typeof handle.read>) => {
        if (fsMetrics.delayReadMs > 0) await delay(fsMetrics.delayReadMs);
        const result = await origRead(...readArgs);
        if (fsMetrics.recording) fsMetrics.readBytes += result.bytesRead;
        return result;
      }) as typeof handle.read;
      return handle;
    }) as typeof actual.open,
    readFile: (async (...args: Parameters<typeof actual.readFile>) => {
      if (fsMetrics.recording) fsMetrics.readFileCalls += 1;
      const out = await actual.readFile(...args);
      if (fsMetrics.recording) {
        fsMetrics.readBytes += typeof out === 'string' ? Buffer.byteLength(out) : out.byteLength;
      }
      return out;
    }) as typeof actual.readFile,
    stat: (async (...args: Parameters<typeof actual.stat>) => {
      if (fsMetrics.recording) fsMetrics.statCalls += 1;
      return await actual.stat(...args);
    }) as typeof actual.stat,
    lstat: (async (...args: Parameters<typeof actual.lstat>) => {
      if (fsMetrics.recording) {
        fsMetrics.lstatCalls += 1;
        fsMetrics.inFlightLstat += 1;
        fsMetrics.maxLstatConcurrency = Math.max(fsMetrics.maxLstatConcurrency, fsMetrics.inFlightLstat);
      }
      try {
        if (fsMetrics.recording && fsMetrics.delayLstatMs > 0) await delay(fsMetrics.delayLstatMs);
        return await actual.lstat(...args);
      } finally {
        if (fsMetrics.recording) fsMetrics.inFlightLstat -= 1;
      }
    }) as typeof actual.lstat,
    realpath: (async (...args: Parameters<typeof actual.realpath>) => {
      if (fsMetrics.recording) fsMetrics.realpathCalls += 1;
      return await actual.realpath(...args);
    }) as typeof actual.realpath,
  };
});

import { AgentExternalSessionTranscriptRawRecordSchema } from '@happier-dev/plugin-sdk/sessions/external';
import { pageAntigravityConversationCandidates } from './conversationStore.js';
import {
  pageAntigravityTranscriptLines,
  readAntigravityTranscriptLinesAfter,
  readAntigravityTranscriptTail,
  snapshotAntigravityTranscriptSource,
} from './transcript/jsonl.js';
import { createAntigravityExternalSessionsContribution } from './externalSessions.js';

function resetMetrics(opts: Readonly<{ delayLstatMs?: number }> = {}) {
  fsMetrics.recording = false;
  fsMetrics.openCalls = 0;
  fsMetrics.readFileCalls = 0;
  fsMetrics.statCalls = 0;
  fsMetrics.lstatCalls = 0;
  fsMetrics.realpathCalls = 0;
  fsMetrics.readBytes = 0;
  fsMetrics.inFlightLstat = 0;
  fsMetrics.maxLstatConcurrency = 0;
  fsMetrics.delayLstatMs = opts.delayLstatMs ?? 0;
  fsMetrics.activeFiles = 0;
  fsMetrics.peakFiles = 0;
  fsMetrics.delayReadMs = 0;
}

async function createConversation(brainDir: string, conversationId: string, lines: readonly string[]): Promise<string> {
  const logsDir = join(brainDir, conversationId, '.system_generated', 'logs');
  await mkdir(logsDir, { recursive: true });
  const transcriptPath = join(logsDir, 'transcript_full.jsonl');
  await writeFile(transcriptPath, `${lines.join('\n')}\n`, 'utf8');
  return transcriptPath;
}

afterEach(() => {
  resetMetrics();
  vi.restoreAllMocks();
});

describe('Antigravity cliPrint high-leverage cost contracts', () => {
  it('bounds open transcript files while hydrating the whole local history', async () => {
    const brainDir = await mkdtemp(join(tmpdir(), 'happier-agy-perf-history-'));
    try {
      const candidates = [];
      for (let i = 0; i < 220; i += 1) {
        const remoteSessionId = `history-${i}`;
        const primaryPath = await createConversation(brainDir, remoteSessionId, [
          JSON.stringify({ step_index: 0, type: 'USER_INPUT', content: `<USER_REQUEST>Title ${i}</USER_REQUEST>` }),
        ]);
        candidates.push({ remoteSessionId, updatedAtMs: 0, logFacts: { primaryPath, sizeBytes: null } });
      }

      const contribution = createAntigravityExternalSessionsContribution({});
      fsMetrics.recording = true;
      fsMetrics.delayReadMs = 20;
      const result = await contribution.hydrateCandidates({
        signal: new AbortController().signal,
        deadlineAtMs: Date.now() + 60_000,
        maxSerializedBytes: 4 * 1024 * 1024,
        source: { kind: 'antigravityCliPrint', brainDir },
        candidates,
      });
      if (!result.ok) throw new Error(result.code);
      expect(result.value.candidates.map((candidate) => candidate.title)).toEqual(candidates.map((_, i) => `Title ${i}`));
      expect(fsMetrics.peakFiles).toBeLessThanOrEqual(16);
      expect(fsMetrics.activeFiles).toBe(0);
    } finally {
      await rm(brainDir, { recursive: true, force: true });
    }
  });

  it('hoists brainDir realpath, runs candidate resolution concurrently, and avoids redundant stat calls', async () => {
    const brainDir = await mkdtemp(join(tmpdir(), 'happier-agy-perf-candidates-'));
    try {
      for (let i = 0; i < 24; i += 1) {
        const id = `conv-${String(i).padStart(2, '0')}`;
        await createConversation(brainDir, id, [
          JSON.stringify({ step_index: 0, type: 'USER_INPUT', content: `<USER_REQUEST>Title ${i}</USER_REQUEST>` }),
        ]);
      }

      resetMetrics({ delayLstatMs: 4 });
      fsMetrics.recording = true;
      const t0 = performance.now();
      const page = await pageAntigravityConversationCandidates({
        brainDir,
        maxItems: 24,
      });
      const elapsedMs = performance.now() - t0;
      const metrics = {
        elapsedMs,
        statCalls: fsMetrics.statCalls,
        realpathCalls: fsMetrics.realpathCalls,
        maxLstatConcurrency: fsMetrics.maxLstatConcurrency,
        count: page.candidates.length,
      };
      fsMetrics.recording = false;

      console.info('AGY_PERF_CANDIDATES', JSON.stringify(metrics));
      expect(page.candidates).toHaveLength(24);
      // Verify directoryEntryOffset strictly ascending (exact order preserved)
      for (let i = 1; i < page.candidates.length; i += 1) {
        expect(page.candidates[i]!.directoryEntryOffset).toBeGreaterThan(page.candidates[i - 1]!.directoryEntryOffset);
      }
      // 2 stat calls for sourceGeneration (before + after) + 24 head-scanner stats; 0 redundant snapshot stat() calls!
      expect(metrics.statCalls).toBeLessThanOrEqual(28);
      // 1 hoisted realpath(brainDir) + 24 transcript realpath()s (not 48!)
      expect(metrics.realpathCalls).toBeLessThanOrEqual(26);
      expect(metrics.maxLstatConcurrency).toBeGreaterThanOrEqual(4);
    } finally {
      await rm(brainDir, { recursive: true, force: true });
    }
  });

  it('links and relinks without opening the transcript for its title', async () => {
    const brainDir = await mkdtemp(join(tmpdir(), 'happier-agy-perf-identity-'));
    try {
      const remoteSessionId = 'conversation-identity';
      await createConversation(brainDir, remoteSessionId, [
        JSON.stringify({ step_index: 0, type: 'USER_INPUT', text: 'Prompt' }),
      ]);
      const contribution = createAntigravityExternalSessionsContribution({});
      const request = {
        source: { kind: 'antigravityCliPrint', brainDir },
        remoteSessionId,
        signal: new AbortController().signal,
      };
      resetMetrics();
      fsMetrics.recording = true;
      const linked = await contribution.resolveLinkIdentity(request);
      if (!linked.ok) throw new Error(linked.code);
      const relinked = await contribution.resolveLinkedIdentity({
        ...request, source: linked.value.source, linkData: linked.value.linkData,
      });
      fsMetrics.recording = false;
      expect(relinked).toEqual(linked);
      expect(fsMetrics.openCalls).toBe(0);
    } finally {
      await rm(brainDir, { recursive: true, force: true });
    }
  });

  it('tails incrementally without re-reading the full file and shares one FD across page and read-after', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'happier-agy-perf-jsonl-'));
    try {
      const transcriptPath = join(dir, 'transcript_full.jsonl');
      const lines = Array.from({ length: 1000 }, (_, i) => JSON.stringify({
        ...(i % 2 === 0 ? { id: `step-${i}` } : {}),
        type: 'planner_response',
        text: `payload-${i}-${'z'.repeat(2000)}`,
      }));
      await writeFile(transcriptPath, `${lines.join('\n')}\n`, 'utf8');

      // 1. readAntigravityTranscriptTail: initial + unchanged poll + 1-line append
      const initial = await readAntigravityTranscriptTail({ path: transcriptPath });
      expect(initial.records).toHaveLength(1000);

      resetMetrics();
      fsMetrics.recording = true;
      const t0 = performance.now();
      const unchanged = await readAntigravityTranscriptTail({ path: transcriptPath, cursor: initial.cursor });
      const unchangedMs = performance.now() - t0;
      const unchangedBytes = fsMetrics.readBytes;
      const unchangedReadFileCalls = fsMetrics.readFileCalls;
      fsMetrics.recording = false;
      expect(unchanged.records).toEqual([]);

      await appendFile(transcriptPath, `${JSON.stringify({ id: 'step-new', type: 'planner_response', text: 'appended' })}\n`, 'utf8');
      resetMetrics();
      fsMetrics.recording = true;
      const t1 = performance.now();
      const appended = await readAntigravityTranscriptTail({ path: transcriptPath, cursor: unchanged.cursor });
      const appendedMs = performance.now() - t1;
      const appendedBytes = fsMetrics.readBytes;
      fsMetrics.recording = false;
      expect(appended.records).toEqual([{ id: 'step-new', type: 'planner_response', text: 'appended' }]);

      // 2. pageAntigravityTranscriptLines: single shared FileHandle
      const snap = await snapshotAntigravityTranscriptSource(transcriptPath);
      if (!snap) throw new Error('Expected snapshot');
      resetMetrics();
      fsMetrics.recording = true;
      const page = await pageAntigravityTranscriptLines({
        path: transcriptPath,
        conversationId: 'conv-perf',
        sourceRevision: snap.sourceRevision,
        maxItems: 40,
        maxBytes: 256 * 1024,
      });
      const pageOpens = fsMetrics.openCalls;
      fsMetrics.recording = false;
      expect(page.kind).toBe('page');
      if (page.kind !== 'page') throw new Error('Expected page');

      // 3. readAntigravityTranscriptLinesAfter with 50 malformed lines: single shared FileHandle, hoisted last-byte check
      const malformedBatch = Array.from({ length: 50 }, (_, i) => `{malformed-${i}`).join('\n')
        + `\n${JSON.stringify({ id: 'step-after-malformed', type: 'planner_response', text: 'ok' })}\n`;
      await appendFile(transcriptPath, malformedBatch, 'utf8');
      resetMetrics();
      fsMetrics.recording = true;
      const after = await readAntigravityTranscriptLinesAfter({
        path: transcriptPath,
        conversationId: 'conv-perf',
        sourceRevision: snap.sourceRevision,
        cursor: page.tailCursor,
        maxItems: 100,
        maxBytes: 256 * 1024,
      });
      const afterOpens = fsMetrics.openCalls;
      fsMetrics.recording = false;
      expect(after.kind).toBe('advanced');

      console.info('AGY_PERF_JSONL', JSON.stringify({
        unchangedBytes,
        unchangedReadFileCalls,
        unchangedMs,
        appendedBytes,
        appendedMs,
        pageOpens,
        afterOpens,
      }));
      expect(unchangedReadFileCalls).toBe(0);
      expect(unchangedBytes).toBeLessThanOrEqual(8192);
      expect(appendedBytes).toBeLessThanOrEqual(16384);
      expect(pageOpens).toBeLessThanOrEqual(1);
      expect(afterOpens).toBeLessThanOrEqual(1);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('skips Zod/deep-clone projection on discarded lookback and non-text tool records during content search', async () => {
    const brainDir = await mkdtemp(join(tmpdir(), 'happier-agy-perf-mapper-'));
    try {
      const conversationId = 'conv-heavy-tools';
      const heavyPayload = { nested: Array.from({ length: 50 }, (_, k) => ({ k, data: 'v'.repeat(200) })) };
      const lines: string[] = [
        JSON.stringify({ step_index: 0, type: 'USER_INPUT', content: '<USER_REQUEST>Start heavy session</USER_REQUEST>' }),
      ];
      for (let i = 1; i <= 100; i += 1) {
        lines.push(JSON.stringify({
          step_index: i * 2 - 1,
          type: 'planner_response',
          tool_calls: [{ name: 'run_command', args: heavyPayload }],
        }));
        lines.push(JSON.stringify({
          step_index: i * 2,
          type: 'run_command',
          output: heavyPayload,
        }));
      }
      lines.push(JSON.stringify({
        step_index: 201,
        type: 'USER_INPUT',
        content: '<USER_REQUEST>needle-target-phrase here</USER_REQUEST>',
      }));
      await createConversation(brainDir, conversationId, lines);

      const contribution = createAntigravityExternalSessionsContribution({ env: {} });
      const parseSpy = vi.spyOn(AgentExternalSessionTranscriptRawRecordSchema, 'parse');

      // 1. Content search over 200 heavy tool records + 1 user hit
      parseSpy.mockClear();
      const t0 = performance.now();
      const searchResult = await contribution.listCandidates({
        source: { kind: 'antigravityCliPrint', brainDir },
        searchTerm: 'needle-target-phrase',
        searchTarget: 'content',
        maxItems: 20,
        maxSerializedBytes: 512 * 1024,
        signal: new AbortController().signal,
        ripgrep: { run: async () => ({ exitCode: 0, stdout: 'hit\0', stderr: '' }) },
      });
      const searchMs = performance.now() - t0;
      const searchZodCalls = parseSpy.mock.calls.length;
      expect(searchResult.ok).toBe(true);
      if (!searchResult.ok) throw new Error('Expected ok search result');
      expect(searchResult.value.candidates).toHaveLength(1);
      expect(searchResult.value.candidates[0]?.match?.messageIndex).toBe(201);
      expect(searchResult.value.candidates[0]?.messageCount).toBe(202);

      // 2. pageTranscript requesting only the last 2 items (with 32-record lookback before + at tail!)
      parseSpy.mockClear();
      const t1 = performance.now();
      const pageResult = await contribution.pageTranscript({
        source: { kind: 'antigravityCliPrint', brainDir },
        remoteSessionId: conversationId,
        direction: 'older',
        maxItems: 2,
        maxSerializedBytes: 512 * 1024,
        signal: new AbortController().signal,
      });
      const pageMs = performance.now() - t1;
      const pageZodCalls = parseSpy.mock.calls.length;
      expect(pageResult.ok).toBe(true);
      if (!pageResult.ok) throw new Error('Expected ok page result');
      expect(pageResult.value.items).toHaveLength(2);

      console.info('AGY_PERF_MAPPER', JSON.stringify({
        searchZodCalls,
        searchMs,
        pageZodCalls,
        pageMs,
      }));
      // Content search must not Zod-parse all 200 tool records (only 0-1 for final user match)!
      expect(searchZodCalls).toBeLessThanOrEqual(2);
      // pageTranscript for 2 items (1 tool_result + 1 user_message) must not Zod-parse 64 lookback records!
      expect(pageZodCalls).toBeLessThanOrEqual(4);
    } finally {
      await rm(brainDir, { recursive: true, force: true });
    }
  });
});
