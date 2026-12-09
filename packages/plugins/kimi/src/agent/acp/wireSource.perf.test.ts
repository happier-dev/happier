import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { createKimiWireSource } from './wireSource.js';

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe('kimi wireSource performance cost contract', () => {
  it('delivers large buffered subagent turns without O(N^2) Array.shift() and releases ended tools in O(D + E)', async () => {
    const root = await mkdtemp(join(tmpdir(), 'kimi-wiresource-perf-'));
    roots.push(root);
    const cwd = join(root, 'workspace');
    const kimiHome = join(root, '.kimi-code');
    const sessionId = 'sess-perf-1';
    const sessionDir = join(kimiHome, 'sessions', 'hash-a', sessionId);
    const wireDir = join(sessionDir, 'agents', 'main');
    await mkdir(cwd, { recursive: true });
    await mkdir(wireDir, { recursive: true });

    const wirePath = join(wireDir, 'wire.jsonl');
    await writeFile(wirePath, `${JSON.stringify({ type: 'metadata', protocol_version: '1.5', created_at: 1793637011919 })}\n`);
    await writeFile(
      join(kimiHome, 'session_index.jsonl'),
      `${JSON.stringify({ sessionId, sessionDir, workDir: cwd })}\n`,
    );

    let onLineHandler: ((entry: { line: string }) => Promise<void>) | null = null;
    const deliveredTexts: string[] = [];
    let finishedOutcome: unknown = null;
    const releasedTools: string[] = [];
    let allowContinuation = false;

    const ac = new AbortController();
    const factory = createKimiWireSource();
    const source = await factory({
      cwd,
      env: { KIMI_CODE_HOME: kimiHome, HOME: root },
      sessionId,
      agentVersion: '2.9.0',
      signal: ac.signal,
      fail(error: Error) {
        throw error;
      },
      registerContinuation() {
        return true;
      },
      beginContinuation() {
        if (!allowContinuation) return null;
        return {
          async update(update: Record<string, unknown>) {
            const content = update.content as { text?: string } | undefined;
            if (content?.text) deliveredTexts.push(content.text);
          },
          async finish(outcome: unknown) {
            finishedOutcome = outcome;
          },
        };
      },
      releaseToolCalls(ids: readonly string[]) {
        releasedTools.push(...ids);
      },
      async followJournal(params: { onLine: (entry: { line: string }) => Promise<void> }) {
        onLineHandler = params.onLine;
        return {
          async drainNow() {},
          async close() {},
        };
      },
    } as Parameters<typeof factory>[0]);

    expect(onLineHandler).not.toBeNull();
    const emit = (record: unknown) => onLineHandler!({ line: JSON.stringify(record) });

    // Foreground turn 0 emits 150 tool calls, registers detached task-1, and finishes
    await emit({ type: 'turn.prompt', agentId: 'main', turnId: 0, origin: { kind: 'user' } });
    for (let t = 0; t < 150; t += 1) {
      await emit({
        type: 'context.append_loop_event',
        agentId: 'main',
        event: {
          type: 'tool.call',
          uuid: `uuid-${t}`,
          turnId: '0',
          step: 1,
          stepUuid: 'step-0',
          toolCallId: `call-${t}`,
          name: 'Bash',
          args: {},
        },
      });
    }
    await emit({
      type: 'task.started',
      agentId: 'main',
      info: { taskId: 'task-1', kind: 'process', detached: true, parentToolCallId: 'call-0', status: 'running' },
    });
    await emit({ type: 'turn.ended', agentId: 'main', turnId: 0, reason: 'completed' });

    // Subagent turn 1 buffers 1,000 streaming updates BEFORE foreground releases continuation
    await emit({
      type: 'turn.prompt',
      agentId: 'main',
      turnId: 1,
      origin: { kind: 'task', taskId: 'task-1', status: 'completed' },
    });
    const updateCount = 1000;
    for (let i = 0; i < updateCount; i += 1) {
      await emit({
        type: 'context.append_loop_event',
        agentId: 'main',
        event: {
          type: 'content.part',
          turnId: '1',
          part: { type: 'text', text: `chunk-${i}` },
        },
      });
    }
    await emit({ type: 'turn.ended', agentId: 'main', turnId: 1, reason: 'completed' });

    // Release continuation and count Array.prototype.shift() calls during drain
    allowContinuation = true;
    let shiftCalls = 0;
    const origShift = Array.prototype.shift;
    Array.prototype.shift = function patchedShift(this: unknown[]) {
      shiftCalls += 1;
      return origShift.call(this);
    };
    try {
      await source.catchUp({ foregroundActive: false });
    } finally {
      Array.prototype.shift = origShift;
    }

    expect(deliveredTexts).toHaveLength(updateCount);
    expect(deliveredTexts[0]).toBe('chunk-0');
    expect(deliveredTexts[updateCount - 1]).toBe(`chunk-${updateCount - 1}`);
    expect(finishedOutcome).toEqual({ kind: 'completed' });
    expect(releasedTools).toHaveLength(150);
    // O(1) cursor-based delivery uses 0 Array.prototype.shift() calls (instead of 1,001 O(N^2) shifts!)
    expect(shiftCalls).toBe(0);

    await source.dispose();
  });
});
