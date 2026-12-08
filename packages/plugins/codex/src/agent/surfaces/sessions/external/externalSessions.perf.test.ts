import { appendFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

const fsMetrics = vi.hoisted(() => ({
  recording: false,
  openCalls: 0,
  statCalls: 0,
  readdirCalls: 0,
  readBytes: 0,
  inFlightReaddir: 0,
  maxReaddirConcurrency: 0,
  inFlightStat: 0,
  maxStatConcurrency: 0,
  inFlightOpen: 0,
  maxOpenConcurrency: 0,
  delayReaddirMs: 0,
  delayStatMs: 0,
  delayOpenMs: 0,
}));

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  const delay = (ms: number) => ms > 0 ? new Promise<void>((resolve) => setTimeout(resolve, ms)) : Promise.resolve();
  return {
    ...actual,
    default: actual,
    open: (async (...args: Parameters<typeof actual.open>) => {
      if (fsMetrics.recording) {
        fsMetrics.openCalls += 1;
        fsMetrics.inFlightOpen += 1;
        fsMetrics.maxOpenConcurrency = Math.max(fsMetrics.maxOpenConcurrency, fsMetrics.inFlightOpen);
      }
      try {
        if (fsMetrics.recording && fsMetrics.delayOpenMs > 0) await delay(fsMetrics.delayOpenMs);
        const handle = await actual.open(...args);
        const origRead = handle.read.bind(handle);
        handle.read = (async (...readArgs: Parameters<typeof handle.read>) => {
          const result = await origRead(...readArgs);
          if (fsMetrics.recording) fsMetrics.readBytes += result.bytesRead;
          return result;
        }) as typeof handle.read;
        return handle;
      } finally {
        if (fsMetrics.recording) fsMetrics.inFlightOpen -= 1;
      }
    }) as typeof actual.open,
    stat: (async (...args: Parameters<typeof actual.stat>) => {
      if (fsMetrics.recording) {
        fsMetrics.statCalls += 1;
        fsMetrics.inFlightStat += 1;
        fsMetrics.maxStatConcurrency = Math.max(fsMetrics.maxStatConcurrency, fsMetrics.inFlightStat);
      }
      try {
        if (fsMetrics.recording && fsMetrics.delayStatMs > 0) await delay(fsMetrics.delayStatMs);
        return await actual.stat(...args);
      } finally {
        if (fsMetrics.recording) fsMetrics.inFlightStat -= 1;
      }
    }) as typeof actual.stat,
    readdir: (async (...args: Parameters<typeof actual.readdir>) => {
      if (fsMetrics.recording) {
        fsMetrics.readdirCalls += 1;
        fsMetrics.inFlightReaddir += 1;
        fsMetrics.maxReaddirConcurrency = Math.max(fsMetrics.maxReaddirConcurrency, fsMetrics.inFlightReaddir);
      }
      try {
        if (fsMetrics.recording && fsMetrics.delayReaddirMs > 0) await delay(fsMetrics.delayReaddirMs);
        return await actual.readdir(...args);
      } finally {
        if (fsMetrics.recording) fsMetrics.inFlightReaddir -= 1;
      }
    }) as typeof actual.readdir,
  };
});

import { readCodexRolloutHead } from '../../../rollout/discovery/rolloutTitle.js';
import { collectCodexRolloutCandidateEntries } from '../../../rollout/discovery/candidates.js';
import { inventoryCodexRootSessionRolloutFiles } from '../../../rollout/discovery/sessionsForHome.js';
import {
  pageCodexExternalSessionTranscript,
  readAfterCodexExternalSessionTranscript,
} from './transcriptSource.js';

function resetMetrics(opts: Readonly<{ delayReaddirMs?: number; delayStatMs?: number; delayOpenMs?: number }> = {}) {
  fsMetrics.recording = false;
  fsMetrics.openCalls = 0;
  fsMetrics.statCalls = 0;
  fsMetrics.readdirCalls = 0;
  fsMetrics.readBytes = 0;
  fsMetrics.inFlightReaddir = 0;
  fsMetrics.maxReaddirConcurrency = 0;
  fsMetrics.inFlightStat = 0;
  fsMetrics.maxStatConcurrency = 0;
  fsMetrics.inFlightOpen = 0;
  fsMetrics.maxOpenConcurrency = 0;
  fsMetrics.delayReaddirMs = opts.delayReaddirMs ?? 0;
  fsMetrics.delayStatMs = opts.delayStatMs ?? 0;
  fsMetrics.delayOpenMs = opts.delayOpenMs ?? 0;
}

function jsonl(value: unknown): string {
  return `${JSON.stringify(value)}\n`;
}

afterEach(() => {
  resetMetrics();
  vi.restoreAllMocks();
});

describe('Codex external session high-leverage cost contracts', () => {
  it('reuses a single FileHandle per scanned rollout when deadlineAtMs is set', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-codex-perf-fd-'));
    try {
      const codexHome = join(root, 'codex-home');
      const dayDir = join(codexHome, 'sessions', '2026', '07', '23');
      const remoteSessionId = '01980000-0000-7000-8000-000000000001';
      await mkdir(dayDir, { recursive: true });
      const filePath = join(dayDir, `rollout-2026-07-23T08-00-00-${remoteSessionId}.jsonl`);
      const lines = [
        jsonl({ type: 'session_meta', timestamp: '2026-07-23T08:00:00.000Z', payload: { id: remoteSessionId, cwd: '/repo' } }),
        ...Array.from({ length: 3000 }, (_, i) => jsonl({
          type: 'response_item',
          timestamp: '2026-07-23T08:01:00.000Z',
          payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: `msg-${i}-${'a'.repeat(1000)}` }] },
        })),
      ];
      await writeFile(filePath, lines.join(''), 'utf8');

      // 1. readCodexRolloutHead with deadlineAtMs (traverses up to 512KB = 4 chunks of 128KB)
      resetMetrics();
      fsMetrics.recording = true;
      const head = await readCodexRolloutHead(filePath, { deadlineAtMs: Date.now() + 30_000 });
      const headOpens = fsMetrics.openCalls;
      fsMetrics.recording = false;
      expect(head.cwd).toBe('/repo');

      // 2. pageCodexExternalSessionTranscript over ~3.3MB with deadlineAtMs (~52 chunks of 64KB)
      resetMetrics();
      fsMetrics.recording = true;
      const t0 = performance.now();
      const page = await pageCodexExternalSessionTranscript({
        source: { kind: 'codexHome', home: 'user' },
        activeServerDir: join(root, 'active-server'),
        env: { CODEX_HOME: codexHome },
        remoteSessionId,
        direction: 'older',
        maxBytes: 4 * 1024 * 1024,
        maxItems: 4000,
        deadlineAtMs: Date.now() + 30_000,
      });
      const pageElapsedMs = performance.now() - t0;
      const pageOpens = fsMetrics.openCalls;
      fsMetrics.recording = false;

      console.info('CODEX_PERF_FD', JSON.stringify({ headOpens, pageOpens, pageItems: page.items.length, pageElapsedMs }));
      expect(page.items).toHaveLength(3000);
      expect(headOpens).toBeLessThanOrEqual(2);
      expect(pageOpens).toBeLessThanOrEqual(8);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('avoids full-file JSON.parse on first tail append and projects once on steady-state append', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-codex-perf-tail-'));
    try {
      const codexHome = join(root, 'codex-home');
      const dayDir = join(codexHome, 'sessions', '2026', '07', '23');
      const remoteSessionId = '01980000-0000-7000-8000-000000000002';
      await mkdir(dayDir, { recursive: true });
      const filePath = join(dayDir, `rollout-2026-07-23T08-00-00-${remoteSessionId}.jsonl`);
      const bodyLines = [
        jsonl({ type: 'session_meta', timestamp: '2026-07-23T08:00:00.000Z', payload: { id: remoteSessionId, cwd: '/repo' } }),
        ...Array.from({ length: 3000 }, (_, i) => jsonl({
          type: 'response_item',
          timestamp: '2026-07-23T08:01:00.000Z',
          payload: { type: 'message', role: i % 2 === 0 ? 'user' : 'assistant', content: [{ type: 'input_text', text: `history-${i}-${'x'.repeat(1000)}` }] },
        })),
      ];
      await writeFile(filePath, bodyLines.join(''), 'utf8');

      const baseParams = {
        source: { kind: 'codexHome' as const, home: 'user' as const },
        activeServerDir: join(root, 'active-server'),
        env: { CODEX_HOME: codexHome },
        remoteSessionId,
        maxBytes: 64 * 1024,
        maxItems: 50,
      };
      const tail = await readAfterCodexExternalSessionTranscript({ ...baseParams, cursor: 'tail' });
      if (!tail.nextCursor) throw new Error('Expected tailCursor');

      // First append (tailCursor has no semanticState -> bootstrap)
      const firstAppend = [
        jsonl({ type: 'response_item', timestamp: '2026-07-23T09:00:00.000Z', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'first live user' }] } }),
        jsonl({ type: 'response_item', timestamp: '2026-07-23T09:00:01.000Z', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'first live assistant' }] } }),
      ].join('');
      await appendFile(filePath, firstAppend, 'utf8');

      let parseCalls = 0;
      const origParse = JSON.parse;
      vi.spyOn(JSON, 'parse').mockImplementation((...args: Parameters<typeof JSON.parse>) => {
        parseCalls += 1;
        return origParse(...args);
      });
      resetMetrics();
      fsMetrics.recording = true;
      const t1 = performance.now();
      const firstAfter = await readAfterCodexExternalSessionTranscript({ ...baseParams, cursor: tail.nextCursor });
      const firstElapsedMs = performance.now() - t1;
      const firstParseCalls = parseCalls;
      const firstReadBytes = fsMetrics.readBytes;
      fsMetrics.recording = false;

      expect(firstAfter.items).toHaveLength(2);
      if (!firstAfter.nextCursor) throw new Error('Expected semantic nextCursor');

      // Steady-state append (nextCursor has semanticState -> single pass)
      const secondAppend = [
        jsonl({ type: 'response_item', timestamp: '2026-07-23T09:01:00.000Z', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'second live user' }] } }),
        jsonl({ type: 'response_item', timestamp: '2026-07-23T09:01:01.000Z', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'second live assistant' }] } }),
      ].join('');
      await appendFile(filePath, secondAppend, 'utf8');

      parseCalls = 0;
      resetMetrics();
      fsMetrics.recording = true;
      const t2 = performance.now();
      const secondAfter = await readAfterCodexExternalSessionTranscript({ ...baseParams, cursor: firstAfter.nextCursor });
      const secondElapsedMs = performance.now() - t2;
      const secondParseCalls = parseCalls;
      const secondReadBytes = fsMetrics.readBytes;
      fsMetrics.recording = false;

      console.info('CODEX_PERF_TAIL', JSON.stringify({
        firstParseCalls,
        firstReadBytes,
        firstElapsedMs,
        secondParseCalls,
        secondReadBytes,
        secondElapsedMs,
        secondAppendBytes: Buffer.byteLength(secondAppend),
      }));
      expect(secondAfter.items).toHaveLength(2);
      // First append must not JSON.parse all 3,000 historical lines!
      expect(firstParseCalls).toBeLessThan(200);
      // Steady-state append must not re-read/re-parse the appended lines 3-4 times!
      expect(secondParseCalls).toBeLessThanOrEqual(20);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('preserves subagent, assistant-echo, and rollback semantics across fast bootstrap', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-codex-perf-bootstrap-sem-'));
    try {
      const codexHome = join(root, 'codex-home');
      const dayDir = join(codexHome, 'sessions', '2026', '07', '23');
      const remoteSessionId = '01980000-0000-7000-8000-000000000003';
      await mkdir(dayDir, { recursive: true });
      const filePath = join(dayDir, `rollout-2026-07-23T08-00-00-${remoteSessionId}.jsonl`);
      await writeFile(filePath, [
        jsonl({ type: 'session_meta', timestamp: '2026-07-23T08:00:00.000Z', payload: { id: remoteSessionId, cwd: '/repo' } }),
        jsonl({ type: 'response_item', timestamp: '2026-07-23T08:01:00.000Z', payload: { type: 'function_call', name: 'spawn_agent', call_id: 'call-sub-1', arguments: JSON.stringify({ prompt: 'do subwork', nickname: 'worker-1', role: 'helper' }) } }),
        jsonl({ type: 'event_msg', timestamp: '2026-07-23T08:02:00.000Z', payload: { type: 'agent_message', message: 'echoed assistant text' } }),
      ].join(''), 'utf8');

      const baseParams = {
        source: { kind: 'codexHome' as const, home: 'user' as const },
        activeServerDir: join(root, 'active-server'),
        env: { CODEX_HOME: codexHome },
        remoteSessionId,
        maxBytes: 64 * 1024,
        maxItems: 50,
      };
      const tail = await readAfterCodexExternalSessionTranscript({ ...baseParams, cursor: 'tail' });
      if (!tail.nextCursor) throw new Error('Expected tailCursor');

      // Append: (1) duplicate assistant echo (must be suppressed!), (2) tool result completing pending spawn_agent (must carry prompt/nickname/role!)
      await appendFile(filePath, [
        jsonl({ type: 'response_item', timestamp: '2026-07-23T08:02:01.000Z', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'echoed assistant text' }] } }),
        jsonl({ type: 'response_item', timestamp: '2026-07-23T08:02:02.000Z', payload: { type: 'function_call_output', call_id: 'call-sub-1', output: JSON.stringify({ agent_id: 'child-thread-1' }) } }),
      ].join(''), 'utf8');

      const after = await readAfterCodexExternalSessionTranscript({ ...baseParams, cursor: tail.nextCursor });
      expect(after.items).toHaveLength(1);
      expect(after.items[0]?.raw).toMatchObject({
        role: 'agent',
        content: {
          type: 'codex',
          data: {
            type: 'tool-call',
            callId: 'child-thread-1',
            name: 'SubAgent',
            input: { prompt: 'do subwork', nickname: 'worker-1', role: 'helper' },
          },
        },
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('parallelizes discovery directory walks, stats, and head classification without redundant stat calls', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-codex-perf-discovery-'));
    try {
      const codexHome = join(root, 'codex-home');
      const targetId = '01980000-0000-7000-8000-000000000099';
      for (let day = 1; day <= 24; day += 1) {
        const dd = String(day).padStart(2, '0');
        const dir = join(codexHome, 'sessions', '2026', '07', dd);
        await mkdir(dir, { recursive: true });
        for (let idx = 0; idx < 2; idx += 1) {
          const id = day === 24 && idx === 0
            ? targetId
            : `01980000-0000-7000-8000-${String(day * 10 + idx).padStart(12, '0')}`;
          await writeFile(
            join(dir, `rollout-2026-07-${dd}T10-0${idx}-00-${id}.jsonl`),
            jsonl({ type: 'session_meta', timestamp: `2026-07-${dd}T10:0${idx}:00.000Z`, payload: { id, cwd: '/repo' } }),
            'utf8',
          );
        }
      }
      const archiveDir = join(codexHome, 'archived_sessions');
      await mkdir(archiveDir, { recursive: true });
      for (let idx = 0; idx < 8; idx += 1) {
        const id = `01980000-0000-7000-8000-${String(900 + idx).padStart(12, '0')}`;
        await writeFile(
          join(archiveDir, `rollout-2026-07-24T11-0${idx}-00-${id}.jsonl`),
          jsonl({ type: 'session_meta', timestamp: `2026-07-24T11:0${idx}:00.000Z`, payload: { id, cwd: '/repo' } }),
          'utf8',
        );
      }

      // 1. inventoryCodexRootSessionRolloutFiles (non-UUIDv7 id forces reading all heads without preparation)
      resetMetrics({ delayReaddirMs: 4, delayOpenMs: 4 });
      fsMetrics.recording = true;
      const t0 = performance.now();
      const inv = await inventoryCodexRootSessionRolloutFiles({
        codexHome,
        remoteSessionIds: ['non-uuidv7-target-id'],
        signal: new AbortController().signal,
      });
      const invElapsedMs = performance.now() - t0;
      const invReaddirMax = fsMetrics.maxReaddirConcurrency;
      const invOpenMax = fsMetrics.maxOpenConcurrency;
      const invStatCalls = fsMetrics.statCalls;
      fsMetrics.recording = false;

      // 2. collectCodexRolloutCandidateEntries across sessions/ + archived_sessions/
      resetMetrics({ delayReaddirMs: 4, delayStatMs: 4 });
      fsMetrics.recording = true;
      const t1 = performance.now();
      const candidates = await collectCodexRolloutCandidateEntries({
        source: { kind: 'codexHome', home: 'user' },
        activeServerDir: join(root, 'active-server'),
        env: { CODEX_HOME: codexHome },
      });
      const candElapsedMs = performance.now() - t1;
      const candReaddirMax = fsMetrics.maxReaddirConcurrency;
      const candStatMax = fsMetrics.maxStatConcurrency;
      fsMetrics.recording = false;

      console.info('CODEX_PERF_DISCOVERY', JSON.stringify({
        invElapsedMs,
        invReaddirMax,
        invOpenMax,
        invStatCalls,
        candElapsedMs,
        candReaddirMax,
        candStatMax,
        candidateCount: candidates.length,
      }));
      expect(inv.requested).toHaveLength(1);
      expect(candidates).toHaveLength(56);
      expect(invReaddirMax).toBeGreaterThanOrEqual(4);
      expect(invOpenMax).toBeGreaterThanOrEqual(4);
      // 56 uncached files: previously 115 stat calls (3 sourceGen + 56 in indexData + 56 redundant in classifyHead);
      // reusing Stats from readCodexSessionMetaWithStatsFromRollout cuts this in half to 59!
      expect(invStatCalls).toBeLessThanOrEqual(65);
      expect(candReaddirMax).toBeGreaterThanOrEqual(4);
      expect(candStatMax).toBeGreaterThanOrEqual(4);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
