import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createExternalSessionContentSearchControl } from '@happier-dev/plugin-sdk/sessions/file-stores';
import { afterEach, describe, expect, it, vi } from 'vitest';

const fsStats = vi.hoisted(() => ({
  perPathOpens: new Map<string, number>(),
  trackFromOpenNumber: 0,
  activeTrackedOpens: 0,
  peakConcurrentTrackedOpens: 0,
  trackedOpenDelayMs: 0,
  reset() {
    this.perPathOpens.clear();
    this.trackFromOpenNumber = 0;
    this.activeTrackedOpens = 0;
    this.peakConcurrentTrackedOpens = 0;
    this.trackedOpenDelayMs = 0;
  },
}));

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    open: (async (...args: Parameters<typeof actual.open>) => {
      const key = String(args[0]);
      const count = (fsStats.perPathOpens.get(key) ?? 0) + 1;
      fsStats.perPathOpens.set(key, count);
      const tracked = fsStats.trackFromOpenNumber > 0 && count === fsStats.trackFromOpenNumber;
      if (tracked) {
        fsStats.activeTrackedOpens += 1;
        if (fsStats.activeTrackedOpens > fsStats.peakConcurrentTrackedOpens) {
          fsStats.peakConcurrentTrackedOpens = fsStats.activeTrackedOpens;
        }
      }
      try {
        if (tracked && fsStats.trackedOpenDelayMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, fsStats.trackedOpenDelayMs));
        }
        return await actual.open(...args);
      } finally {
        if (tracked) fsStats.activeTrackedOpens -= 1;
      }
    }) as typeof actual.open,
  };
});

import {
  pageCodexExternalSessionTranscript,
  searchCodexExternalTranscript,
} from './transcriptSource.js';

const roots: string[] = [];

afterEach(async () => {
  fsStats.reset();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe('codex transcriptSource W30-F performance cost contract', () => {
  it('avoids O(L * E) linear .some() scans over state.excluded during content search with many excluded ranges', async () => {
    const root = await mkdtemp(join(tmpdir(), 'codex-transcript-excluded-perf-'));
    roots.push(root);
    const dayDir = join(root, 'sessions', '2026', '07', '23');
    await mkdir(dayDir, { recursive: true });

    const sessionId = '11111111-1111-1111-1111-111111111111';
    const filePath = join(dayDir, `rollout-2026-07-23T12-00-00-${sessionId}.jsonl`);
    const lines: string[] = [
      JSON.stringify({
        timestamp: '2026-07-23T12:00:00.000Z',
        type: 'session_meta',
        payload: { id: sessionId, timestamp: '2026-07-23T12:00:00.000Z', cwd: '/repo' },
      }),
    ];

    // Emit 120 rolled-back turns interleaved with 120 retained turns so state.excluded has 120 disjoint ranges
    let ts = Date.parse('2026-07-23T12:00:01.000Z');
    for (let i = 0; i < 120; i += 1) {
      lines.push(JSON.stringify({
        timestamp: new Date(ts++).toISOString(),
        type: 'response_item',
        payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: `kept prompt ${i}` }] },
      }));
      lines.push(JSON.stringify({
        timestamp: new Date(ts++).toISOString(),
        type: 'response_item',
        payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: `kept reply ${i}` }] },
      }));
      lines.push(JSON.stringify({
        timestamp: new Date(ts++).toISOString(),
        type: 'response_item',
        payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: `abandoned prompt ${i}` }] },
      }));
      lines.push(JSON.stringify({
        timestamp: new Date(ts++).toISOString(),
        type: 'response_item',
        payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: `abandoned reply ${i}` }] },
      }));
      lines.push(JSON.stringify({
        timestamp: new Date(ts++).toISOString(),
        type: 'event_msg',
        payload: { type: 'thread_rolled_back', num_turns: 1 },
      }));
    }
    lines.push(JSON.stringify({
      timestamp: new Date(ts++).toISOString(),
      type: 'response_item',
      payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'final unique needle-xyz-98765' }] },
    }));
    await writeFile(filePath, `${lines.join('\n')}\n`);

    const source = { kind: 'codexHome' as const, home: 'user' as const, homePath: root };
    const signal = new AbortController().signal;
    const contentSearchControl = createExternalSessionContentSearchControl({ signal });

    let largeArraySomeCalls = 0;
    const origSome = Array.prototype.some;
    Array.prototype.some = function patchedSome(this: unknown[], ...args: Parameters<typeof origSome>) {
      if (this.length >= 50) largeArraySomeCalls += 1;
      return origSome.apply(this, args);
    };
    try {
      const result = await searchCodexExternalTranscript({
        source,
        env: {},
        remoteSessionId: sessionId,
        query: 'needle-xyz-98765',
        ripgrep: {
          run: async () => ({
            exitCode: 0,
            stdout: `${filePath}\0`,
            stderr: '',
          }),
        },
        signal,
        contentSearchControl,
      });
      expect(result.match?.snippet).toContain('needle-xyz-98765');
      expect(result.match?.messageIndex).toBe(240);
    } finally {
      Array.prototype.some = origSome;
    }

    // Without O(1) cursor/binary search over state.excluded, 480+ lines x 2 passes = ~960 .some() calls on 120-element excluded array
    expect(largeArraySomeCalls).toBe(0);
  });

  it('pages multi-stream rollout sessions concurrently in the backward-scan phase while preserving chronological order', async () => {
    const root = await mkdtemp(join(tmpdir(), 'codex-transcript-streams-perf-'));
    roots.push(root);
    const dayDir = join(root, 'sessions', '2026', '07', '23');
    await mkdir(dayDir, { recursive: true });

    const rootSessionId = '22222222-2222-2222-2222-222222222200';
    for (let i = 0; i < 10; i += 1) {
      const id = i === 0 ? rootSessionId : `22222222-2222-2222-2222-2222222222${String(i).padStart(2, '0')}`;
      const sec = String(i + 1).padStart(2, '0');
      const filePath = join(dayDir, `rollout-2026-07-23T12-00-${sec}-${id}.jsonl`);
      const content = [
        JSON.stringify({
          timestamp: `2026-07-23T12:00:${sec}.000Z`,
          type: 'session_meta',
          payload: i === 0
            ? { id, timestamp: `2026-07-23T12:00:${sec}.000Z`, cwd: '/repo' }
            : { id, session_id: rootSessionId, timestamp: `2026-07-23T12:00:${sec}.000Z`, cwd: '/repo' },
        }),
        JSON.stringify({
          timestamp: `2026-07-23T12:00:${sec}.500Z`,
          type: 'response_item',
          payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: `stream-${i}-older` }] },
        }),
        JSON.stringify({
          timestamp: `2026-07-23T12:01:${sec}.500Z`,
          type: 'response_item',
          payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: `stream-${i}-newer` }] },
        }),
      ].join('\n');
      await writeFile(filePath, `${content}\n`);
    }

    const source = { kind: 'codexHome' as const, home: 'user' as const, homePath: root };
    const signal = new AbortController().signal;

    const firstPage = await pageCodexExternalSessionTranscript({
      source,
      env: {},
      remoteSessionId: rootSessionId,
      direction: 'older',
      maxBytes: 256 * 1024,
      maxItems: 5,
      signal,
    });
    expect(firstPage.nextCursor).toBeTruthy();

    // On page 2 with backward cursor:
    // open #1 = inventory, open #2 = buildTailCursorFromStreams, open #3 = contentAnchorsMatch,
    // open #4 = pageCodexRolloutTranscript backward scan across all 10 streams
    fsStats.reset();
    fsStats.trackFromOpenNumber = 4;
    fsStats.trackedOpenDelayMs = 20;
    const secondPage = await pageCodexExternalSessionTranscript({
      source,
      env: {},
      remoteSessionId: rootSessionId,
      direction: 'older',
      cursor: firstPage.nextCursor!,
      maxBytes: 256 * 1024,
      maxItems: 15,
      signal,
    });

    expect(secondPage.items).toHaveLength(15);
    expect(fsStats.peakConcurrentTrackedOpens).toBeGreaterThanOrEqual(3);
  });
});
