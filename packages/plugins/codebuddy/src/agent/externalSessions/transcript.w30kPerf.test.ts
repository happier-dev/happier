import { appendFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { pageCodeBuddyTranscript, readAfterCodeBuddyTranscript } from './transcript.js';

const bytesRead = vi.hoisted(() => ({ byPath: new Map<string, number>() }));
vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    open: async (...args: Parameters<typeof actual.open>) => {
      const handle = await actual.open(...args);
      const path = String(args[0]);
      const read = handle.read.bind(handle);
      return new Proxy(handle, {
        get(target, property) {
          if (property === 'read') {
            return async (...readArgs: Parameters<typeof read>) => {
              const result = await read(...readArgs);
              bytesRead.byPath.set(path, (bytesRead.byPath.get(path) ?? 0) + result.bytesRead);
              return result;
            };
          }
          const value = Reflect.get(target, property, target);
          return typeof value === 'function' ? value.bind(target) : value;
        },
      });
    },
  };
});

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

function messageLine(id: string, parentId: string | null, role: 'user' | 'assistant', text: string, timestamp = 1788851500000) {
  return JSON.stringify({
    type: 'message',
    id,
    parentId,
    role,
    content: text,
    timestamp,
  }) + '\n';
}

describe('CodeBuddy external transcript W30-K cost contracts', () => {
  it.each([2, 256])('continues a pending branched tail without rereading %i historical rows', async count => {
    const dir = await mkdtemp(join(tmpdir(), 'happier-codebuddy-pending-'));
    roots.push(dir);
    const file = join(dir, 'session.jsonl');
    const history = Array.from({ length: count }, (_, i) =>
      messageLine(`history-${i}`, i === 0 ? null : `history-${i - 1}`, 'user', 'x'.repeat(512)));
    const parentId = `history-${count - 1}`;
    history.push(JSON.stringify({ type: 'resend-fork-notice', id: 'fork', parentId }) + '\n');
    history.push(messageLine('before', parentId, 'assistant', 'before the append'));
    await writeFile(file, history.join(''));
    const request = { file, signal: new AbortController().signal, maxSerializedBytes: 16_384, maxItems: 1 };
    const initial = await pageCodeBuddyTranscript(request);
    const suffix = messageLine('first', 'before', 'user', 'first append')
      + messageLine('second', 'first', 'assistant', 'second append');
    await appendFile(file, suffix);
    const first = await readAfterCodeBuddyTranscript({ ...request, cursor: initial.tailCursor });
    expect(first).toMatchObject({ outcome: 'advanced', hasMore: true, items: [{ id: 'first' }] });
    if (first.outcome !== 'advanced') throw new Error('Missing first append');
    bytesRead.byPath.delete(file);
    const second = await readAfterCodeBuddyTranscript({ ...request, cursor: first.nextCursor });
    expect(second).toMatchObject({ outcome: 'advanced', hasMore: false, items: [{ id: 'second' }] });
    const fileBytes = Buffer.byteLength(history.join('') + suffix);
    // Backward reads can revisit a window to locate the preceding delivered item.
    const backwardReadBytes = 2 * Math.min(fileBytes, request.maxSerializedBytes);
    expect(bytesRead.byPath.get(file)).toBeLessThanOrEqual(backwardReadBytes);
    if (second.outcome !== 'advanced') throw new Error('Missing second append');
    expect(await readAfterCodeBuddyTranscript({ ...request, cursor: second.nextCursor }))
      .toEqual({ outcome: 'already_current' });
    bytesRead.byPath.delete(file);
  });

  it('collects multi-page fallback tail appends without O(N²) Array.prototype.unshift() shifts', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'happier-codebuddy-w30k-'));
    roots.push(dir);
    const file = join(dir, 'session-1.jsonl');

    // Initial transcript with a resend-fork-notice so branch=true enters the fallback multi-page collector.
    await writeFile(file, [
      messageLine('m-0', null, 'user', 'initial prompt', 1788851500000),
      JSON.stringify({ type: 'resend-fork-notice', id: 'fork-0', parentId: 'm-0', timestamp: 1788851500001 }) + '\n',
      messageLine('m-1', 'm-0', 'assistant', 'initial reply', 1788851500002),
    ].join(''));

    const signal = new AbortController().signal;
    const initial = await pageCodeBuddyTranscript({
      file,
      maxItems: 10,
      maxSerializedBytes: 64 * 1024,
      signal,
    });
    expect(initial.items).toHaveLength(2);

    // Append 240 new messages spanning multiple 20KB backward pages along the active branch.
    const appendedLines: string[] = [];
    let prev = 'm-1';
    const pad = 'b'.repeat(300);
    for (let i = 2; i < 242; i += 1) {
      const id = `m-${i}`;
      appendedLines.push(messageLine(id, prev, i % 2 === 0 ? 'user' : 'assistant', `turn-${i} ${pad}`, 1788851500000 + i));
      prev = id;
    }
    await appendFile(file, appendedLines.join(''));

    const unshiftSpy = vi.spyOn(Array.prototype, 'unshift');
    try {
      const result = await readAfterCodeBuddyTranscript({
        file,
        cursor: initial.tailCursor,
        maxItems: 20,
        maxSerializedBytes: 20_000,
        signal,
      });

      expect(result.outcome).toBe('advanced');
      if (result.outcome !== 'advanced') throw new Error(`Expected advanced, got ${result.outcome}`);
      expect(result.items).toHaveLength(20);
      expect(result.items[0]?.id).toBe('m-2');
      expect(result.items.at(-1)?.id).toBe('m-21');
      expect(result.hasMore).toBe(true);
      // Old fallback loop called appended.unshift(...page.items) on every backward page.
      expect(unshiftSpy).not.toHaveBeenCalled();
    } finally {
      unshiftSpy.mockRestore();
    }
  });
});
