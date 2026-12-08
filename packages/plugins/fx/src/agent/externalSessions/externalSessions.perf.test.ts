import * as nodeCrypto from 'node:crypto';
import { appendFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import * as nodeFsPromises from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentExternalSessionsInvocation } from '@happier-dev/plugin-sdk/sessions/external';

import { createFxExternalSessionsContribution } from './contribution.js';

const counters = {
  toolResultReads: 0,
  eventsBytesRead: 0,
  hashes: 0,
  realpaths: 0,
  opendirs: 0,
};
let trackedToolDir = '';
let trackedEventsPath = '';

function resetCounters() {
  counters.toolResultReads = 0;
  counters.eventsBytesRead = 0;
  counters.hashes = 0;
  counters.realpaths = 0;
  counters.opendirs = 0;
}

vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    readFile: vi.fn(async (...args: Parameters<typeof actual.readFile>) => {
      const p = String(args[0]);
      if (trackedToolDir && p.startsWith(trackedToolDir + sep)) counters.toolResultReads += 1;
      return actual.readFile(...args);
    }),
    open: vi.fn(async (...args: Parameters<typeof actual.open>) => {
      const p = String(args[0]);
      const handle = await actual.open(...args);
      if (trackedEventsPath && p === trackedEventsPath) {
        const origRead = handle.read.bind(handle);
        handle.read = (async (...readArgs: Parameters<typeof handle.read>) => {
          const res = await (origRead as (...a: unknown[]) => Promise<{ bytesRead: number; buffer: unknown }>)(...readArgs);
          counters.eventsBytesRead += res.bytesRead;
          return res;
        }) as typeof handle.read;
      }
      return handle;
    }),
    realpath: vi.fn(async (...args: Parameters<typeof actual.realpath>) => {
      counters.realpaths += 1;
      return actual.realpath(...args);
    }),
    opendir: vi.fn(async (...args: Parameters<typeof actual.opendir>) => {
      counters.opendirs += 1;
      return actual.opendir(...args);
    }),
  };
});

vi.mock('node:crypto', async importOriginal => {
  const actual = await importOriginal<typeof import('node:crypto')>();
  return {
    ...actual,
    createHash: vi.fn((...args: Parameters<typeof actual.createHash>) => {
      counters.hashes += 1;
      return actual.createHash(...args);
    }),
  };
});

const roots: string[] = [];
afterEach(async () => {
  trackedToolDir = '';
  trackedEventsPath = '';
  vi.clearAllMocks();
  vi.unstubAllEnvs();
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});

function makeInvocation(): AgentExternalSessionsInvocation {
  return {
    signal: new AbortController().signal,
    maxSerializedBytes: 1024 * 1024,
    exec: {} as never,
    managedEndpointRead: async () => { throw new Error('unused'); },
    ripgrep: { run: async ({ paths }: { paths: readonly string[] }) => ({ exitCode: 0, stdout: paths.join('\0') + '\0', stderr: '' }) },
  };
}

describe('FX external sessions performance cost contracts', () => {
  it('lazily reads tool-results only for returned rows, runs O(1) idle polls, and incrementally reads appended turns', async () => {
    void nodeCrypto;
    void nodeFsPromises;
    const home = await mkdtemp(join(tmpdir(), 'happier-fx-perf-'));
    roots.push(home);
    vi.stubEnv('HOME', home);
    vi.stubEnv('USERPROFILE', home);

    const sessionId = 'large-fx-session';
    const sessionDir = join(home, '.fx', 'sessions', sessionId);
    const toolDir = join(sessionDir, 'tool-results');
    await mkdir(toolDir, { recursive: true });

    await writeFile(join(sessionDir, 'session.json'), JSON.stringify({
      schema_version: 4,
      id: sessionId,
      origin_workspace_root: '/repo',
      workspace_root: '/repo',
      created_at_ms: 1792490400000,
      updated_at_ms: 1792490400010,
      conversation_language: 'en',
      provider: 'openai',
      model: 'fixture-model',
      effort: 'medium',
      fast_mode: false,
      title: 'large perf session',
      subagent_child: false,
    }));

    const turnCount = 150;
    const frames: string[] = [];
    let seq = 0;
    const sidecarBody = 'tool output payload ' + 'x'.repeat(8_000);
    for (let t = 0; t < turnCount; t++) {
      const handle = `result-read_file-${String(t).padStart(4, '0')}.txt`;
      await writeFile(join(toolDir, handle), `${sidecarBody} turn=${t}`);
      const callId = `call-${t}`;
      frames.push(JSON.stringify({ schema_version: 3, seq: ++seq, timestamp_ms: 1792490400000 + seq, event: { user: { text: `prompt ${t}`, images: [] } } }));
      frames.push(JSON.stringify({ schema_version: 3, seq: ++seq, timestamp_ms: 1792490400000 + seq, event: { tool_call: { call_id: callId, tool_name: 'read_file', arguments_json: `{"turn":${t}}` } } }));
      frames.push(JSON.stringify({ schema_version: 3, seq: ++seq, timestamp_ms: 1792490400000 + seq, event: { tool_result: { call_id: callId, tool_name: 'read_file', status: 'success', artifact_ref: handle, tool_image_handle: null, completeness: 'complete', stored_bytes: sidecarBody.length } } }));
      frames.push(JSON.stringify({ schema_version: 3, seq: ++seq, timestamp_ms: 1792490400000 + seq, event: { assistant: { text: `reply ${t}` } } }));
      frames.push(JSON.stringify({ schema_version: 3, seq: ++seq, timestamp_ms: 1792490400000 + seq, event: { turn_completed: { files: [], turn_summary: null } } }));
    }
    const eventsPath = join(sessionDir, 'events.jsonl');
    const eventsBody = frames.join('\n') + '\n';
    await writeFile(eventsPath, eventsBody);
    const eventsSize = Buffer.byteLength(eventsBody);

    trackedToolDir = await nodeFsPromises.realpath(toolDir);
    trackedEventsPath = await nodeFsPromises.realpath(eventsPath);

    const contribution = createFxExternalSessionsContribution();
    const invocation = makeInvocation();
    const source = { kind: 'fxHome' };

    // 1. Page last 8 items (2 turns = 2 tool results!) out of 150 turns (600 items, 150 tool results)
    resetCounters();
    const tPage = performance.now();
    const page = await contribution.pageTranscript({ ...invocation, source, remoteSessionId: sessionId, direction: 'older', maxItems: 8 });
    const pageMs = performance.now() - tPage;
    const pageMetrics = { ...counters, wallMs: Number(pageMs.toFixed(2)) };
    console.log('[perf:fx:page]', JSON.stringify({ eventsSize, turnCount, ...pageMetrics }));

    expect(page.ok).toBe(true);
    if (!page.ok || !page.value.tailCursor) throw new Error('expected ok page');
    expect(page.value.items).toHaveLength(8);

    // 2. Idle readAfterTranscript
    resetCounters();
    const tIdle = performance.now();
    const idle = await contribution.readAfterTranscript({ ...invocation, source, remoteSessionId: sessionId, cursor: page.value.tailCursor, maxItems: 50 });
    const idleMs = performance.now() - tIdle;
    const idleMetrics = { ...counters, wallMs: Number(idleMs.toFixed(2)) };
    console.log('[perf:fx:idle]', JSON.stringify(idleMetrics));
    expect(idle).toMatchObject({ ok: true, value: { outcome: 'already_current' } });

    // 3. Active append readAfterTranscript (append 10 new text-only turns = 20 items, testing O(P) not O(P*N) fxPrefix!)
    const appendedFrames: string[] = [];
    for (let a = 0; a < 10; a++) {
      appendedFrames.push(JSON.stringify({ schema_version: 3, seq: ++seq, timestamp_ms: 1792490400000 + seq, event: { user: { text: `appended user ${a}`, images: [] } } }));
      appendedFrames.push(JSON.stringify({ schema_version: 3, seq: ++seq, timestamp_ms: 1792490400000 + seq, event: { assistant: { text: `appended reply ${a}` } } }));
      appendedFrames.push(JSON.stringify({ schema_version: 3, seq: ++seq, timestamp_ms: 1792490400000 + seq, event: { turn_completed: { files: [], turn_summary: null } } }));
    }
    await appendFile(eventsPath, appendedFrames.join('\n') + '\n');

    resetCounters();
    const tAppend = performance.now();
    const after = await contribution.readAfterTranscript({ ...invocation, source, remoteSessionId: sessionId, cursor: page.value.tailCursor, maxItems: 50 });
    const appendMs = performance.now() - tAppend;
    const appendMetrics = { ...counters, wallMs: Number(appendMs.toFixed(2)) };
    console.log('[perf:fx:append]', JSON.stringify(appendMetrics));

    expect(after).toMatchObject({ ok: true, value: { outcome: 'advanced', hasMore: false } });
    if (!after.ok || after.value.outcome !== 'advanced') throw new Error('expected advanced');
    expect(after.value.items).toHaveLength(20);
    expect(after.value.items[0]?.id).toBe(`fx:${turnCount * 5 + 1}`);

    // Cost contracts:
    // Page of 8 items must read ONLY <= 3 tool-result sidecars (NOT all 150!).
    expect(pageMetrics.toolResultReads).toBeLessThanOrEqual(3);

    // Idle must read 0 bytes of events.jsonl and 0 tool-result sidecars!
    expect(idleMetrics.eventsBytesRead).toBe(0);
    expect(idleMetrics.toolResultReads).toBe(0);

    // Active append of 20 items: must read only bounded tail witness + delta (<= 48KB, NOT full ~120KB+ events), 0 old tool-result reads, and <= 4 hashes (NOT 20+ fxPrefix calls)!
    expect(appendMetrics.toolResultReads).toBe(0);
    expect(appendMetrics.eventsBytesRead).toBeLessThan(48_000);
    expect(appendMetrics.hashes).toBeLessThanOrEqual(5);
  });

  it('hoists root realpath and parallelizes resolveSource and metadata listCandidates across 50 sessions', async () => {
    const home = await mkdtemp(join(tmpdir(), 'happier-fx-list-perf-'));
    roots.push(home);
    vi.stubEnv('HOME', home);
    vi.stubEnv('USERPROFILE', home);

    const sessionCount = 50;
    for (let i = 0; i < sessionCount; i++) {
      const id = `session-${String(i).padStart(3, '0')}`;
      const sDir = join(home, '.fx', 'sessions', id);
      await mkdir(sDir, { recursive: true });
      await writeFile(join(sDir, 'session.json'), JSON.stringify({
        schema_version: 4,
        id,
        origin_workspace_root: `/repo/${i}`,
        workspace_root: `/repo/${i}`,
        created_at_ms: 1792490400000 + i,
        updated_at_ms: 1792490400010 + i,
        conversation_language: 'en',
        provider: 'openai',
        model: 'fixture-model',
        effort: 'medium',
        fast_mode: false,
        title: `title ${i}`,
        subagent_child: false,
      }));
      await writeFile(join(sDir, 'events.jsonl'), '');
    }

    const contribution = createFxExternalSessionsContribution();
    const invocation = makeInvocation();
    const source = { kind: 'fxHome' };

    resetCounters();
    const tList = performance.now();
    const listed = await contribution.listCandidates({ ...invocation, source, maxItems: sessionCount, searchTarget: 'metadata' });
    const listMs = performance.now() - tList;
    const listMetrics = { ...counters, wallMs: Number(listMs.toFixed(2)) };
    console.log('[perf:fx:list]', JSON.stringify({ sessionCount, ...listMetrics }));

    expect(listed.ok).toBe(true);
    if (!listed.ok) throw new Error(listed.code);
    expect(listed.value.candidates).toHaveLength(sessionCount);

    resetCounters();
    const tResolve = performance.now();
    const resolved = await contribution.resolveSource({ ...invocation, source });
    const resolveMs = performance.now() - tResolve;
    const resolveMetrics = { ...counters, wallMs: Number(resolveMs.toFixed(2)) };
    console.log('[perf:fx:resolveSource]', JSON.stringify({ sessionCount, ...resolveMetrics }));

    expect(resolved.ok).toBe(true);
    // resolveSource must NOT call discoverAgentAccountingJsonlSource (0 opendirs)!
    expect(resolveMetrics.opendirs).toBe(0);
    // listCandidates must hoist realpath(root) once (<= 2*sessionCount + 2 realpaths instead of 3*sessionCount).
    expect(listMetrics.realpaths).toBeLessThanOrEqual(sessionCount * 2 + 2);
  });
});
