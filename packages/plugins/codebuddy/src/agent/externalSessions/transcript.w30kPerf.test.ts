import { appendFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { pageCodeBuddyTranscript, readAfterCodeBuddyTranscript } from './transcript.js';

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
