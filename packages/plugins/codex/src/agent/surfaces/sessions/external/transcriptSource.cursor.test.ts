import { createWriteStream } from 'node:fs';
import { appendFile, mkdir, mkdtemp, readFile, rename, rm, stat, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { zstdCompressSync } from 'node:zlib';

import { describe, expect, it, vi } from 'vitest';
import { AgentExternalSessionTranscriptRawRecordSchema } from '@happier-dev/plugin-sdk/sessions/external';
import { createExternalSessionContentSearchControl } from '@happier-dev/plugin-sdk/sessions/file-stores';
import { projectCodexExternalSessionTranscriptPageToAgent } from './models.js';

import {
  decodeCodexExternalBackwardCursor,
  pageCodexExternalSessionTranscript,
  readAfterCodexExternalSessionTranscript,
  searchCodexExternalTranscript,
  CodexExternalTranscriptSourceUnavailableError,
  CodexContentSearchYield,
  type CodexContentSearchProgress,
} from './transcriptSource.js';

vi.mock(import('node:fs'), async (importOriginal) => {
  const fs = await importOriginal();
  return { ...fs, createWriteStream: vi.fn(fs.createWriteStream) };
});

function jsonl(value: unknown): string {
  return `${JSON.stringify(value)}\n`;
}

function rollout(params: Readonly<{
  remoteSessionId: string;
  rootSessionId?: string;
  timestamp: string;
  messages: readonly string[];
}>): string {
  return [
    jsonl({
      type: 'session_meta',
      timestamp: params.timestamp,
      payload: {
        id: params.remoteSessionId,
        ...(params.rootSessionId ? { session_id: params.rootSessionId } : {}),
        timestamp: params.timestamp,
        cwd: '/repo/codex-transcript-cursor',
      },
    }),
    ...params.messages.map((message, index) => jsonl({
      type: 'response_item',
      timestamp: new Date(Date.parse(params.timestamp) + (index + 1) * 1_000).toISOString(),
      payload: {
        type: 'message',
        role: 'assistant',
        content: [{ type: 'output_text', text: message }],
      },
    })),
  ].join('');
}

function largeAppendOrientedRollout(params: Readonly<{
  remoteSessionId: string;
  timestamp: string;
}>): string {
  return rollout({
    ...params,
    messages: [
      `sampled-prefix-A${'p'.repeat(5 * 1024)}`,
      `unsampled-interior-${'i'.repeat(12 * 1024)}`,
      `${'b'.repeat(5 * 1024)}prior-watermark-boundary-X`,
      'newest cursor boundary',
    ],
  });
}

async function createFixture(): Promise<Readonly<{
  root: string;
  codexHome: string;
  dayDir: string;
  remoteSessionId: string;
}>> {
  const root = await mkdtemp(join(tmpdir(), 'happier-codex-transcript-cursor-'));
  const codexHome = join(root, 'codex-home');
  const dayDir = join(codexHome, 'sessions', '2026', '07', '23');
  await mkdir(dayDir, { recursive: true });
  return {
    root,
    codexHome,
    dayDir,
    remoteSessionId: '11111111-1111-1111-1111-111111111111',
  };
}

function sourceParams(fixture: Readonly<{
  root: string;
  codexHome: string;
  remoteSessionId: string;
}>) {
  return {
    source: { kind: 'codexHome', home: 'user' } as const,
    activeServerDir: join(fixture.root, 'active-server'),
    env: { CODEX_HOME: fixture.codexHome } as NodeJS.ProcessEnv,
    remoteSessionId: fixture.remoteSessionId,
  };
}

/**
 * A canonical page legitimately mixes assistant message rows with the parent
 * `SubAgent` tool-call row that anchors a child thread, so membership checks
 * read the message text as an option instead of demanding one from every row.
 */
function readTranscriptItemMessage(item: Readonly<{ raw: unknown }>): string | null {
  const raw = item.raw as Readonly<{
    content?: Readonly<{ data?: Readonly<{ message?: unknown }> }>;
  }>;
  const message = raw.content?.data?.message;
  return typeof message === 'string' ? message : null;
}

function transcriptItemText(item: Readonly<{ raw: unknown }>): string {
  const message = readTranscriptItemMessage(item);
  if (message === null) throw new Error('Expected a Codex agent message item');
  return message;
}

function decodeCursorRecord(cursor: string): Record<string, unknown> {
  return JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as Record<string, unknown>;
}

function encodeCursorRecord(cursor: Record<string, unknown>): string {
  return Buffer.from(JSON.stringify(cursor), 'utf8').toString('base64url');
}

function decodeSingleStreamCursor(cursor: string): Record<string, unknown> {
  const record = decodeCursorRecord(cursor);
  const streams = Array.isArray(record.streams) ? record.streams : [];
  if (
    streams.length !== 1
    || !streams[0]
    || typeof streams[0] !== 'object'
    || Array.isArray(streams[0])
  ) {
    throw new Error('Expected one Codex rollout cursor stream');
  }
  return streams[0] as Record<string, unknown>;
}

describe('Codex external transcript cursor generations', () => {
  it('pages a compressed legacy rollout without modifying it or requiring SQLite history', async () => {
    const fixture = await createFixture();
    try {
      const timestamp = '2026-07-23T10:00:00.000Z';
      const path = join(fixture.dayDir, `rollout-2026-07-23T10-00-00-${fixture.remoteSessionId}.jsonl.zst`);
      const compressed = zstdCompressSync(Buffer.from(rollout({
        remoteSessionId: fixture.remoteSessionId, timestamp, messages: ['oldest from compressed history', 'latest from compressed history'],
      })));
      const plain = path.slice(0, -4);
      const request = { ...sourceParams(fixture), direction: 'older' as const, maxBytes: 8_192, maxItems: 1 };
      await writeFile(plain, rollout({
        remoteSessionId: fixture.remoteSessionId, timestamp, messages: ['oldest from compressed history', 'latest from compressed history'],
      }));
      const original = await pageCodexExternalSessionTranscript(request);
      await rm(plain);
      await writeFile(path, compressed);
      const before = await stat(path);
      const latest = await pageCodexExternalSessionTranscript(request);
      expect(latest.items.map(transcriptItemText)).toEqual(['latest from compressed history']);
      expect(latest.items).toEqual(original.items);
      expect(latest.nextCursor).toBeTruthy();
      const older = await pageCodexExternalSessionTranscript({ ...request, cursor: latest.nextCursor! });
      expect(older.items.map(transcriptItemText)).toEqual(['oldest from compressed history']);
      expect(await readFile(path)).toEqual(compressed);
      expect((await stat(path)).mtimeMs).toBe(before.mtimeMs);
      await expect(stat(path.slice(0, -4))).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it('keeps recorder-tagged compaction output out of append reads before the checkpoint', async () => {
    const fixture = await createFixture();
    try {
      const filePath = join(fixture.dayDir, `rollout-2026-07-23T08-00-00-${fixture.remoteSessionId}.jsonl`);
      await writeFile(filePath, rollout({ remoteSessionId: fixture.remoteSessionId,
        timestamp: '2026-07-23T08:00:00.000Z', messages: ['Earlier answer'] }));
      const params = { ...sourceParams(fixture), direction: 'older' as const, maxBytes: 64 * 1024, maxItems: 100 };
      const tail = await readAfterCodexExternalSessionTranscript({ ...params, cursor: 'tail' });
      await appendFile(filePath, [
        { type: 'response_item', payload: { type: 'message', role: 'assistant',
          content: [{ type: 'output_text', text: 'Your answer' }] }, metadata: { compaction_output: false } },
        { type: 'response_item', payload: { type: 'message', role: 'assistant',
          content: [{ type: 'output_text', text: 'Internal compaction context' }] }, metadata: { compaction_output: true } },
      ].map((record, index) => jsonl({ timestamp: new Date(Date.parse('2026-07-23T08:00:02Z') + index * 1000).toISOString(), ...record })).join(''));

      const after = await readAfterCodexExternalSessionTranscript({ ...params, cursor: tail.nextCursor! });
      expect(after.items.map(transcriptItemText)).toEqual(['Your answer']);
      const page = await pageCodexExternalSessionTranscript(params);
      expect(page.items.map(transcriptItemText)).toEqual(['Earlier answer', 'Your answer']);
      const search = await searchCodexExternalTranscript({ ...params, query: 'Internal compaction context',
        ripgrep: { run: async () => ({ exitCode: 0, stdout: `${filePath}\0`, stderr: '' }) } });
      expect(search.match).toBeUndefined();
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it('excludes native compaction output from pages, append reads and content search', async () => {
    const fixture = await createFixture();
    try {
      const filePath = join(fixture.dayDir, `rollout-2026-07-23T08-00-00-${fixture.remoteSessionId}.jsonl`);
      await writeFile(filePath, rollout({ remoteSessionId: fixture.remoteSessionId,
        timestamp: '2026-07-23T08:00:00.000Z', messages: ['Earlier answer'] }));
      const params = { ...sourceParams(fixture), direction: 'older' as const, maxBytes: 64 * 1024, maxItems: 100 };
      const tail = await readAfterCodexExternalSessionTranscript({ ...params, cursor: 'tail' });
      // Reconstructed from recorded Codex 0.162.1 incident rows 19–23.
      // Text is replaced and optional fields omitted; record families and the
      // observed exact native compaction suffix association are preserved.
      await appendFile(filePath, [
        { type: 'response_item', payload: { type: 'reasoning', summary: [] } },
        { type: 'response_item', payload: { type: 'message', role: 'assistant',
          content: [{ type: 'output_text', text: 'Internal compaction context' }] } },
        { type: 'event_msg', payload: { type: 'token_count', info: {} } },
        { type: 'compacted', payload: { message: 'Native wrapper\nInternal compaction context', replacement_history: [] } },
        { type: 'response_item', payload: { type: 'message', role: 'assistant',
          content: [{ type: 'output_text', text: 'Your answer' }] } },
        // Constructed neighbouring control: a native marker alone cannot
        // classify a genuine answer as its summary without matching content.
        { type: 'compacted', payload: { message: 'A separate remote summary', replacement_history: [] } },
      ].map((record, index) => jsonl({ timestamp: new Date(Date.parse('2026-07-23T08:00:02Z') + index * 1000).toISOString(), ...record })).join(''));
      const page = await pageCodexExternalSessionTranscript(params);
      expect(page.items.map(transcriptItemText)).toEqual(['Earlier answer', 'Your answer']);
      const pagedText: string[] = [];
      let cursor: string | undefined;
      while (true) {
        const smallerPage = await pageCodexExternalSessionTranscript({ ...params, maxItems: 1, cursor });
        pagedText.unshift(...smallerPage.items.map(transcriptItemText));
        if (!smallerPage.hasMore) break;
        expect(smallerPage.nextCursor).not.toBe(cursor);
        cursor = smallerPage.nextCursor ?? undefined;
      }
      expect(pagedText).toEqual(['Earlier answer', 'Your answer']);
      const after = await readAfterCodexExternalSessionTranscript({ ...params, cursor: tail.nextCursor! });
      expect(after.items.map(transcriptItemText)).toEqual(['Your answer']);
      const search = await searchCodexExternalTranscript({ ...params, query: 'Internal compaction context',
        ripgrep: { run: async () => ({ exitCode: 0, stdout: `${filePath}\0`, stderr: '' }) } });
      expect(search.match).toBeUndefined();
      // An already-expired cooperative clock yields after each committed native
      // row. This crosses the compaction marker without mocking the decoder.
      let progress: CodexContentSearchProgress | undefined;
      const recordedText = await readFile(filePath, 'utf8');
      const markerOffset = Buffer.byteLength(recordedText.slice(0,
        recordedText.lastIndexOf('\n', recordedText.indexOf('"type":"compacted"')) + 1));
      let yieldedAtMarker = false;
      while (true) {
        try {
          const resumed = await searchCodexExternalTranscript({ ...params, query: 'Internal compaction context',
            progress, contentSearchControl: createExternalSessionContentSearchControl({ deadlineAtMs: 0 }),
            ripgrep: { run: async () => ({ exitCode: 0, stdout: `${filePath}\0`, stderr: '' }) } });
          expect(resumed.match).toBeUndefined();
          break;
        } catch (error) {
          if (!(error instanceof CodexContentSearchYield)) throw error;
          progress = error.progress;
          yieldedAtMarker ||= progress.streams[0]?.selectionEndOffsetBytes === markerOffset;
        }
      }
      expect(yieldedAtMarker).toBe(true);
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it.each(['item', 'byte'] as const)('pages both child records across a backward %s boundary', async budget => {
    const fixture = await createFixture();
    try {
      const filePath = join(fixture.dayDir, `rollout-2026-07-23T08-00-00-${fixture.remoteSessionId}.jsonl`);
      await writeFile(filePath, jsonl({ type: 'session_meta', payload: { id: fixture.remoteSessionId } })
        + jsonl({ type: 'response_item', payload: { type: 'message', role: 'user',
          content: [{ type: 'input_text', text: '<subagent_notification>{"agent_id":"child-thread","status":{"completed":"done"}}</subagent_notification>' }] } }));
      const params = { ...sourceParams(fixture), direction: 'older' as const, maxBytes: 64 * 1024, maxItems: 10 };
      const together = await pageCodexExternalSessionTranscript(params);
      expect(together.items.map(item => item.raw)).toMatchObject([
        { content: { data: { type: 'tool-call', callId: 'child-thread' } } },
        { content: { data: { type: 'tool-call-result', callId: 'child-thread' } } },
      ]);
      expect(together.hasMore).toBe(false);

      const split = budget === 'item' ? { ...params, maxItems: 1 } : {
        ...params, maxBytes: together.items.reduce((bytes, item) => bytes + Buffer.byteLength(JSON.stringify(item)), 0) - 1,
      };
      const newest = await pageCodexExternalSessionTranscript(split);
      expect(newest.items).toEqual(together.items.slice(1));
      expect(newest.hasMore).toBe(true);
      if (!newest.nextCursor) throw new Error('Expected the remaining projection to have a cursor');
      const older = await pageCodexExternalSessionTranscript({ ...split, cursor: newest.nextCursor });
      expect(older.items).toEqual(together.items.slice(0, 1));
      expect(older).toMatchObject({ hasMore: false, nextCursor: null });
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it('resumes inside one native row with semantic state from before that row', async () => {
    const fixture = await createFixture();
    try {
      const filePath = join(fixture.dayDir, `rollout-2026-07-23T08-00-00-${fixture.remoteSessionId}.jsonl`);
      await writeFile(filePath, rollout({ remoteSessionId: fixture.remoteSessionId,
        timestamp: '2026-07-23T08:00:00.000Z', messages: ['before completion'] }));
      const params = { ...sourceParams(fixture), maxBytes: 64 * 1024, maxItems: 1 };
      const tail = await readAfterCodexExternalSessionTranscript({ ...params, cursor: 'tail' });
      if (!tail.nextCursor) throw new Error('Expected tail watermark');
      // A completion for a previously unseen child emits its missing spawn
      // anchor and the completion from the same native row.
      await appendFile(filePath, jsonl({ type: 'response_item', payload: { type: 'message', role: 'user',
        content: [{ type: 'input_text', text: '<subagent_notification>{"agent_id":"child-thread","status":{"completed":"done"}}</subagent_notification>' }] } }));
      const first = await readAfterCodexExternalSessionTranscript({ ...params, cursor: tail.nextCursor });
      expect(first.items).toHaveLength(1);
      expect(first.items[0]?.raw).toMatchObject({ content: { data: { type: 'tool-call', callId: 'child-thread' } } });
      if (!first.nextCursor) throw new Error('Expected same-row continuation');
      const second = await readAfterCodexExternalSessionTranscript({ ...params, cursor: first.nextCursor });
      expect(second.items).toHaveLength(1);
      expect(second.items[0]?.raw).toMatchObject({ content: { data: { type: 'tool-call-result', callId: 'child-thread' } } });
      expect(second.items[0]?.id).not.toBe(first.items[0]?.id);
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it('reconstructs pending native collaboration from cursor row references and suppresses later duplicate spawns', async () => {
    const fixture = await createFixture();
    try {
      const filePath = join(fixture.dayDir, `rollout-2026-07-23T08-00-00-${fixture.remoteSessionId}.jsonl`);
      await writeFile(filePath, rollout({ remoteSessionId: fixture.remoteSessionId,
        timestamp: '2026-07-23T08:00:00.000Z', messages: ['before collaboration'] }));
      const params = { ...sourceParams(fixture), maxBytes: 64 * 1024, maxItems: 10 };
      const tail = await readAfterCodexExternalSessionTranscript({ ...params, cursor: 'tail' });
      if (!tail.nextCursor) throw new Error('Expected tail watermark');
      await appendFile(filePath, jsonl({ type: 'response_item', payload: { type: 'function_call', name: 'spawn_agent',
        call_id: 'pending-spawn', arguments: JSON.stringify({ prompt: 'correlated native prompt', nickname: 'worker' }) } }));
      const pending = await readAfterCodexExternalSessionTranscript({ ...params, cursor: tail.nextCursor });
      if (!pending.nextCursor) throw new Error('Expected pending-call continuation');
      await appendFile(filePath, jsonl({ type: 'response_item', payload: { type: 'function_call_output',
        call_id: 'pending-spawn', output: JSON.stringify({ agent_id: 'child-thread' }) } }));
      const spawned = await readAfterCodexExternalSessionTranscript({ ...params, cursor: pending.nextCursor });
      expect(spawned.items).toHaveLength(1);
      expect(spawned.items[0]?.raw).toMatchObject({ content: { data: { name: 'SubAgent', callId: 'child-thread',
        input: { prompt: 'correlated native prompt', nickname: 'worker' } } } });
      if (!spawned.nextCursor) throw new Error('Expected spawned continuation');
      await appendFile(filePath, jsonl({ type: 'event_msg', payload: { type: 'collab_agent_spawn_end', new_thread_id: 'child-thread' } }));
      const duplicate = await readAfterCodexExternalSessionTranscript({ ...params, cursor: spawned.nextCursor });
      expect(duplicate.items).toEqual([]);
      expect(duplicate.nextCursor).not.toBe(spawned.nextCursor);
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it('preserves rollback selection, prefix echo suppression and inherited timestamps across bounded forward pages', async () => {
    const fixture = await createFixture();
    try {
      const filePath = join(fixture.dayDir, `rollout-2026-07-23T08-00-00-${fixture.remoteSessionId}.jsonl`);
      const message = (role: 'user' | 'assistant', text: string) => jsonl({
        type: 'response_item', timestamp: '2026-07-23T08:01:00.000Z',
        payload: { type: 'message', role, content: [{ type: role === 'user' ? 'input_text' : 'output_text', text }] },
      });
      await writeFile(filePath, rollout({ remoteSessionId: fixture.remoteSessionId,
        timestamp: '2026-07-23T08:00:00.000Z', messages: ['prefix echo'] }));
      const tail = await readAfterCodexExternalSessionTranscript({ ...sourceParams(fixture), cursor: 'tail', maxBytes: 64 * 1024, maxItems: 2 });
      if (!tail.nextCursor) throw new Error('Expected a tail watermark');
      await appendFile(filePath, [message('assistant', 'prefix echo'), message('user', 'abandoned question'),
        message('assistant', 'abandoned answer'), jsonl({ type: 'event_msg', payload: { type: 'thread_rolled_back', num_turns: 1 } }),
        message('user', 'second abandoned question'), message('assistant', 'second abandoned answer'),
        jsonl({ type: 'event_msg', payload: { type: 'thread_rolled_back', num_turns: 2 } }),
        message('user', 'kept question'), jsonl({ type: 'unknown_native_record' }), message('assistant', 'kept answer')].join(''));
      let cursor = tail.nextCursor;
      const items: Awaited<ReturnType<typeof readAfterCodexExternalSessionTranscript>>['items'][number][] = [];
      for (let pageIndex = 0; pageIndex < 10; pageIndex += 1) {
        const page = await readAfterCodexExternalSessionTranscript({ ...sourceParams(fixture), cursor, maxBytes: 64 * 1024, maxItems: 2 });
        items.push(...page.items);
        if (!page.nextCursor || page.nextCursor === cursor) break;
        cursor = page.nextCursor;
      }
      expect(items.map(item => item.raw.role === 'user' ? (item.raw.content as { text: string }).text : readTranscriptItemMessage(item)))
        .toEqual(['kept question', 'Agent emitted an unsupported content block.', 'kept answer']);
      expect(items[1]?.createdAtMs).toBe(Date.parse('2026-07-23T08:01:00.000Z'));
      expect(new Set(items.map(item => item.id)).size).toBe(items.length);
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it('rejects empty anchored backward vectors', () => {
    expect(decodeCodexExternalBackwardCursor(encodeCursorRecord({
      v: 5,
      kind: 'codexBackwardStreamVector',
      sourceGeneration: ['home-generation', 'sessions-generation'],
      streams: [],
    }))).toBeNull();
  });

  it('rejects writer-impossible backward watermark offsets', () => {
    expect(decodeCodexExternalBackwardCursor(encodeCursorRecord({
      v: 5,
      kind: 'codexBackwardStreamVector',
      sourceGeneration: ['home-generation', 'sessions-generation'],
      streams: [{
        fileRelPath: 'sessions/2026/07/23/rollout-session.jsonl',
        physicalGeneration: '1:2:3',
        endOffsetBytes: 42,
        fingerprintOffsetBytes: 84,
        contentFingerprint: 'a'.repeat(64),
      }],
    }))).toBeNull();
  });

  it('rejects duplicate rollout paths in an anchored backward vector', () => {
    const stream = {
      fileRelPath: 'sessions/2026/07/23/rollout-session.jsonl',
      physicalGeneration: '1:2:3',
      endOffsetBytes: 42,
      fingerprintOffsetBytes: 42,
      contentFingerprint: 'a'.repeat(64),
    };
    expect(decodeCodexExternalBackwardCursor(encodeCursorRecord({
      v: 5,
      kind: 'codexBackwardStreamVector',
      sourceGeneration: ['home-generation', 'sessions-generation'],
      streams: [stream, stream],
    }))).toBeNull();
  });

  it('rejects missing history when no native execution boundary is available', async () => {
    const fixture = await createFixture();
    try {
      await expect(readAfterCodexExternalSessionTranscript({
        ...sourceParams(fixture),
        cursor: 'tail',
        maxBytes: 64 * 1024,
        maxItems: 20,
      })).rejects.toThrow('Codex native history is unavailable');
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it('rejects a released preview cursor when complete native history is unavailable', async () => {
    const fixture = await createFixture();
    try {
      await expect(readAfterCodexExternalSessionTranscript({
        ...sourceParams(fixture),
        cursor: 'eyJ2IjoyLCJraW5kIjoiY29kZXhGb3J3YXJkQXBwU2VydmVyIiwidXBkYXRlZEF0TXMiOjE3MzYwMDAxMDAwMDAsInByZXZpZXdUZXh0IjoiUmVsZWFzZWQgcHJldmlldyJ9',
        maxBytes: 64 * 1024,
        maxItems: 20,
      })).rejects.toThrow('Codex native history is unavailable');
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it('reports already current when the same rollout source still exists without newer items', async () => {
    const fixture = await createFixture();
    try {
      await writeFile(
        join(
          fixture.dayDir,
          `rollout-2026-07-23T08-00-00-${fixture.remoteSessionId}.jsonl`,
        ),
        rollout({
          remoteSessionId: fixture.remoteSessionId,
          timestamp: '2026-07-23T08:00:00.000Z',
          messages: ['current source fixture'],
        }),
        'utf8',
      );
      await expect(readAfterCodexExternalSessionTranscript({
        ...sourceParams(fixture),
        cursor: 'tail',
        maxBytes: 64 * 1024,
        maxItems: 20,
      })).resolves.toMatchObject({
        items: [],
        readAfterOutcome: 'already_current',
      });
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it('fails closed when a previously missing archived-sessions root appears', async () => {
    const fixture = await createFixture();
    try {
      await writeFile(
        join(
          fixture.dayDir,
          `rollout-2026-07-23T08-00-00-${fixture.remoteSessionId}.jsonl`,
        ),
        rollout({
          remoteSessionId: fixture.remoteSessionId,
          timestamp: '2026-07-23T08:00:00.000Z',
          messages: ['current source fixture'],
        }),
        'utf8',
      );
      const initial = await pageCodexExternalSessionTranscript({
        ...sourceParams(fixture),
        direction: 'older',
        cursor: null,
        maxBytes: 64 * 1024,
        maxItems: 20,
      });
      if (!initial.tailCursor) throw new Error('Expected a Codex tail cursor');
      const initialCursor = decodeCursorRecord(initial.tailCursor);
      expect(initialCursor.sourceGeneration).toContain('missing');

      await mkdir(join(fixture.codexHome, 'archived_sessions'));

      const after = await readAfterCodexExternalSessionTranscript({
        ...sourceParams(fixture),
        cursor: initial.tailCursor,
        maxBytes: 64 * 1024,
        maxItems: 20,
      });
      expect(after).toMatchObject({
        items: [],
        tailCursor: expect.any(String),
        truncated: true,
        readAfterOutcome: 'source_replaced',
      });
      const replacementCursor = decodeCursorRecord(after.tailCursor ?? '');
      expect(replacementCursor.sourceGeneration).not.toEqual(initialCursor.sourceGeneration);
      expect(replacementCursor.streams).toEqual(initialCursor.streams);
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it('allows canonical non-transcript metadata to advance with visible items', async () => {
    const fixture = await createFixture();
    try {
      const rolloutPath = join(
        fixture.dayDir,
        `rollout-2026-07-23T08-00-00-${fixture.remoteSessionId}.jsonl`,
      );
      await writeFile(
        rolloutPath,
        rollout({
          remoteSessionId: fixture.remoteSessionId,
          timestamp: '2026-07-23T08:00:00.000Z',
          messages: ['initial item'],
        }),
        'utf8',
      );
      const initial = await pageCodexExternalSessionTranscript({
        ...sourceParams(fixture),
        direction: 'older',
        cursor: null,
        maxBytes: 64 * 1024,
        maxItems: 20,
      });
      if (!initial.tailCursor) throw new Error('Expected a Codex tail cursor');

      await appendFile(rolloutPath, [
        jsonl({
          type: 'session_meta',
          timestamp: '2026-07-23T08:00:01.000Z',
          payload: {
            id: fixture.remoteSessionId,
            timestamp: '2026-07-23T08:00:01.000Z',
            cwd: '/repo/codex-transcript-cursor',
          },
        }),
        jsonl({
          type: 'response_item',
          timestamp: '2026-07-23T08:00:02.000Z',
          payload: {
            type: 'message',
            role: 'assistant',
            content: [{ type: 'output_text', text: 'visible after metadata record' }],
          },
        }),
      ].join(''), 'utf8');

      const result = await readAfterCodexExternalSessionTranscript({
        ...sourceParams(fixture),
        cursor: initial.tailCursor,
        maxBytes: 64 * 1024,
        maxItems: 20,
      });
      expect(result).toMatchObject({
        items: [expect.objectContaining({
          raw: expect.any(Object),
        })],
        diagnostics: [
          {
            code: 'non_transcript_record_skipped',
            count: 1,
            positions: [expect.any(Number)],
          },
        ],
      });
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it.each([
    jsonl({ type: 'unsupported_record', payload: { privateNativeValue: 'must not be disclosed' } }),
    jsonl({ type: 'response_item', payload: { type: 'message', role: 'assistant', content: null } }),
    '{malformed native json}\n',
    jsonl({ type: 'event_msg', payload: { type: 'thread_rolled_back', num_turns: 'invalid' } }),
  ])('keeps unsupported native records visible across backward and forward paging (%#)', async (unsupportedLine) => {
    const fixture = await createFixture();
    try {
      const rolloutPath = join(
        fixture.dayDir,
        `rollout-2026-07-23T08-00-00-${fixture.remoteSessionId}.jsonl`,
      );
      await writeFile(
        rolloutPath,
        [
          rollout({ remoteSessionId: fixture.remoteSessionId, timestamp: '2026-07-23T08:00:00.000Z', messages: ['before unsupported record'] }),
          unsupportedLine,
          jsonl({ type: 'response_item', timestamp: '2026-07-23T08:00:03.000Z', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'before unsupported record' }] } }),
        ].join(''),
        'utf8',
      );

      const page = await pageCodexExternalSessionTranscript({
        ...sourceParams(fixture),
        direction: 'older',
        maxBytes: 64 * 1024,
        maxItems: 20,
      });
      expect(page.truncated).toBe(false);
      expect(page.items.map(readTranscriptItemMessage)).toEqual(['before unsupported record', 'Agent emitted an unsupported content block.', 'before unsupported record']);
      const fallback = page.items[1]!;
      expect(fallback).toMatchObject({ messageRole: 'agent', raw: { role: 'agent', content: { type: 'acp', agentId: 'codex' } } });
      expect(AgentExternalSessionTranscriptRawRecordSchema.safeParse(fallback.raw).success).toBe(true);
      expect(projectCodexExternalSessionTranscriptPageToAgent(page)?.items).toHaveLength(3);
      expect(JSON.stringify(page)).not.toContain('privateNativeValue');
      expect(page.diagnostics).toContainEqual(expect.objectContaining({ code: 'external_sessions_transcript_unsupported_record', severity: 'benign', count: 1 }));
      const newest = await pageCodexExternalSessionTranscript({ ...sourceParams(fixture), direction: 'older', maxBytes: 64 * 1024, maxItems: 1 });
      expect(newest.items.map(transcriptItemText)).toEqual(['before unsupported record']);
      expect(newest.items[0]?.id).toBe(page.items[2]?.id);
      expect(newest.hasMore).toBe(true);
      const middle = await pageCodexExternalSessionTranscript({ ...sourceParams(fixture), direction: 'older', cursor: newest.nextCursor!, maxBytes: 64 * 1024, maxItems: 1 });
      expect(middle.truncated).toBe(false);
      expect(middle.items.map(readTranscriptItemMessage)).toEqual(['Agent emitted an unsupported content block.']);
      expect(middle.nextCursor).not.toBe(newest.nextCursor);
      const oldest = await pageCodexExternalSessionTranscript({ ...sourceParams(fixture), direction: 'older', cursor: middle.nextCursor!, maxBytes: 64 * 1024, maxItems: 1 });
      expect(oldest.items.map(transcriptItemText)).toEqual(['before unsupported record']);
      expect(oldest.hasMore).toBe(false);

      await writeFile(
        rolloutPath,
        rollout({
          remoteSessionId: fixture.remoteSessionId,
          timestamp: '2026-07-23T08:00:00.000Z',
          messages: ['initial item'],
        }),
        'utf8',
      );
      const initial = await pageCodexExternalSessionTranscript({
        ...sourceParams(fixture),
        direction: 'older',
        maxBytes: 64 * 1024,
        maxItems: 20,
      });
      if (!initial.tailCursor) throw new Error('Expected a Codex tail cursor');

      await appendFile(rolloutPath, [
        unsupportedLine,
        jsonl({
          type: 'response_item',
          timestamp: '2026-07-23T08:00:03.000Z',
          payload: {
            type: 'message',
            role: 'assistant',
            content: [{ type: 'output_text', text: 'visible after unsupported record' }],
          },
        }),
      ].join(''));

      const after = await readAfterCodexExternalSessionTranscript({
        ...sourceParams(fixture),
        cursor: initial.tailCursor,
        maxBytes: 64 * 1024,
        maxItems: 1,
      });
      expect(after.items.map(readTranscriptItemMessage)).toEqual(['Agent emitted an unsupported content block.']);
      expect(after.readAfterOutcome).toBeUndefined();
      expect(after.diagnostics).toContainEqual(expect.objectContaining({ code: 'external_sessions_transcript_unsupported_record', severity: 'benign', count: 1 }));
      expect(after.items[0]?.id).toBe((await pageCodexExternalSessionTranscript({ ...sourceParams(fixture), direction: 'older', maxBytes: 64 * 1024, maxItems: 20 })).items.find((item) => readTranscriptItemMessage(item) === 'Agent emitted an unsupported content block.')?.id);
      const continued = await readAfterCodexExternalSessionTranscript({ ...sourceParams(fixture), cursor: after.nextCursor!, maxBytes: 64 * 1024, maxItems: 20 });
      expect(continued.items.map(transcriptItemText)).toEqual(['visible after unsupported record']);
      expect(continued.truncated).toBe(false);
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it('retries an incomplete native tail without publishing a fallback or skipping its completed message', async () => {
    const fixture = await createFixture();
    try {
      const path = join(fixture.dayDir, `rollout-2026-07-23T08-00-00-${fixture.remoteSessionId}.jsonl`);
      await writeFile(path, rollout({ remoteSessionId: fixture.remoteSessionId, timestamp: '2026-07-23T08:00:00.000Z', messages: ['initial item'] }));
      const initial = await pageCodexExternalSessionTranscript({ ...sourceParams(fixture), direction: 'older', maxBytes: 64 * 1024, maxItems: 20 });
      await appendFile(path, '{"type":"response_item","payload":');
      const incomplete = await readAfterCodexExternalSessionTranscript({ ...sourceParams(fixture), cursor: initial.tailCursor!, maxBytes: 64 * 1024, maxItems: 20 });
      expect(incomplete.items).toEqual([]);
      expect(incomplete.diagnostics).toBeUndefined();
      expect(incomplete.nextCursor).toBe(initial.tailCursor);
      await appendFile(path, '{"type":"message","role":"assistant","content":[{"type":"output_text","text":"completed native tail"}]}}\n');
      const completed = await readAfterCodexExternalSessionTranscript({ ...sourceParams(fixture), cursor: incomplete.nextCursor!, maxBytes: 64 * 1024, maxItems: 20 });
      expect(completed.items.map(transcriptItemText)).toEqual(['completed native tail']);
      expect(completed.truncated).toBe(false);
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it.each([
    { childTimestamp: '2026-07-23T07:59:59.500Z', compressed: false },
    { childTimestamp: '2026-07-23T08:00:01.500Z', compressed: false },
    { childTimestamp: '2026-07-23T08:00:01.500Z', compressed: true },
  ])('keeps paging and search ordinals consistent across a rollout family ($childTimestamp, compressed=$compressed)', async ({ childTimestamp, compressed }) => {
    const fixture = await createFixture();
    try {
      const suffix = compressed ? '.jsonl.zst' : '.jsonl';
      const rootPath = join(fixture.dayDir, `rollout-2026-07-23T08-00-00-${fixture.remoteSessionId}${suffix}`);
      const native = rollout({ remoteSessionId: fixture.remoteSessionId, timestamp: '2026-07-23T08:00:00.000Z', messages: ['before unsupported', 'after unsupported'] }).split('\n');
      native.splice(2, 0, '{malformed native json}');
      native.splice(1, 0, JSON.stringify({ type: 'event_msg', timestamp: '2026-07-23T08:00:00.000Z', payload: { type: 'collab_agent_spawn_end', new_thread_id: '22222222-2222-2222-2222-222222222222' } }));
      const rootRecords = native.join('\n');
      const childPath = join(fixture.dayDir, `rollout-child-thread${suffix}`);
      const childRecords = rollout({ remoteSessionId: '22222222-2222-2222-2222-222222222222', rootSessionId: fixture.remoteSessionId, timestamp: childTimestamp, messages: ['child output'] });
      await writeFile(rootPath, compressed ? zstdCompressSync(rootRecords) : rootRecords);
      await writeFile(childPath, compressed ? zstdCompressSync(childRecords) : childRecords);
      const writes = vi.mocked(createWriteStream);
      writes.mockClear();
      const complete = await pageCodexExternalSessionTranscript({ ...sourceParams(fixture), direction: 'older', maxBytes: 64 * 1024, maxItems: 20 });
      expect(complete.items).toHaveLength(5);
      for (const maxItems of [1, 2]) {
        let cursor: string | undefined;
        const ids: string[] = [];
        for (let pageIndex = 0; pageIndex < 6; pageIndex += 1) {
          const page = await pageCodexExternalSessionTranscript({ ...sourceParams(fixture), direction: 'older', cursor, maxBytes: 64 * 1024, maxItems });
          expect(page.truncated).toBe(false);
          ids.unshift(...page.items.map((item) => item.id));
          if (!page.hasMore) break;
          expect(page.nextCursor).not.toBe(cursor);
          cursor = page.nextCursor ?? undefined;
        }
        expect(ids).toEqual(complete.items.map((item) => item.id));
      }
      for (const query of ['after unsupported', 'child output']) {
        const search = await searchCodexExternalTranscript({ ...sourceParams(fixture), query, ripgrep: { run: async () => ({ exitCode: 0, stdout: `${rootPath}\0${childPath}\0`, stderr: '' }) } });
        expect(search.match?.messageIndex).toBe(complete.items.findIndex((item) => readTranscriptItemMessage(item) === query));
        expect(search.partial).toBe(true);
      }
      if (compressed) {
        expect(writes.mock.results.map(result => result.value.bytesWritten).sort((a, b) => a - b))
          .toEqual([Buffer.byteLength(rootRecords), Buffer.byteLength(childRecords)].sort((a, b) => a - b));
      }
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it('preserves the scanner oversized-row boundary in backward pages and legacy semantic bootstrap', async () => {
    const fixture = await createFixture();
    try {
      const filePath = join(fixture.dayDir, `rollout-2026-07-23T08-00-00-${fixture.remoteSessionId}.jsonl`);
      await writeFile(
        filePath,
        rollout({
          remoteSessionId: fixture.remoteSessionId,
          timestamp: '2026-07-23T08:00:00.000Z',
          messages: ['oldest item', '🙂'.repeat(2_100_000), 'newest item'],
        }),
      );
      const first = await pageCodexExternalSessionTranscript({
        ...sourceParams(fixture),
        direction: 'older',
        maxBytes: 64 * 1024,
        maxItems: 1,
      });
      expect(first.items.map(transcriptItemText)).toEqual(['newest item']);
      expect(first.hasMore).toBe(true);
      if (!first.nextCursor) throw new Error('Expected a Codex browse cursor');

      await expect(pageCodexExternalSessionTranscript({
        ...sourceParams(fixture),
        direction: 'older',
        cursor: first.nextCursor,
        maxBytes: 64 * 1024,
        maxItems: 1,
      })).rejects.toMatchObject({ code: 'JSONL_RECORD_TOO_LARGE', retryable: false });
      if (!first.tailCursor) throw new Error('Expected a tail watermark');
      await expect(readAfterCodexExternalSessionTranscript({ ...sourceParams(fixture), cursor: first.tailCursor,
        maxBytes: 64 * 1024, maxItems: 1 })).resolves.toMatchObject({ items: [], readAfterOutcome: 'already_current' });
      await appendFile(filePath, jsonl({ type: 'response_item', timestamp: '2026-07-23T09:00:00.000Z', payload: {
        type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'after oversized native row' }],
      } }));
      await expect(readAfterCodexExternalSessionTranscript({ ...sourceParams(fixture), cursor: first.tailCursor,
        maxBytes: 64 * 1024, maxItems: 1 })).rejects.toMatchObject({ code: 'JSONL_RECORD_TOO_LARGE', retryable: false });
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it.each(['forward', 'backward'] as const)('reports malformed rollout UTF-8 by byte offset in the %s read', async (path) => {
    const fixture = await createFixture();
    try {
      const rolloutPath = join(
        fixture.dayDir,
        `rollout-2026-07-23T08-00-00-${fixture.remoteSessionId}.jsonl`,
      );
      await writeFile(
        rolloutPath,
        rollout({
          remoteSessionId: fixture.remoteSessionId,
          timestamp: '2026-07-23T08:00:00.000Z',
          messages: ['initial item'],
        }),
      );
      const initial = await pageCodexExternalSessionTranscript({
        ...sourceParams(fixture),
        direction: 'older',
        cursor: null,
        maxBytes: 64 * 1024,
        maxItems: 20,
      });
      if (!initial.tailCursor) throw new Error('Expected a Codex tail cursor');

      const before = (await readFile(rolloutPath)).byteLength;
      const prefix = Buffer.from(
        '{"type":"response_item","timestamp":"2026-07-23T08:00:02.000Z","payload":{"type":"message","role":"assistant","content":[{"type":"output_text","text":"',
        'utf8',
      );
      await appendFile(
        rolloutPath,
        Buffer.concat([prefix, Buffer.from([0xff]), Buffer.from('"}]}}\n', 'utf8')]),
      );

      const bounds = {
        ...sourceParams(fixture),
        maxBytes: 64 * 1024,
        maxItems: 20,
      };
      const page = path === 'backward'
        ? pageCodexExternalSessionTranscript({ ...bounds, direction: 'older' })
        : readAfterCodexExternalSessionTranscript({ ...bounds, cursor: initial.tailCursor });
      await expect(page).resolves.toMatchObject({
        items: path === 'backward' ? initial.items : [],
        diagnostics: [{
          code: 'malformed_source_utf8',
          severity: 'required',
          count: 1,
          positions: [before + prefix.byteLength],
        }],
      });
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it('explicitly resets provenance-pinned released and unrecognized forward cursors, then writes anchored v7', async () => {
    const fixture = await createFixture();
    try {
      await writeFile(
        join(
          fixture.dayDir,
          `rollout-2026-07-23T08-00-00-${fixture.remoteSessionId}.jsonl`,
        ),
        rollout({
          remoteSessionId: fixture.remoteSessionId,
          timestamp: '2026-07-23T08:00:00.000Z',
          messages: ['predecessor cursor fixture'],
        }),
        'utf8',
      );
      const provenancePinnedCursors = [
        // cli-v0.2.1 (b1d15a8a9c241737d1ca9b167459901e6259173a) and
        // cli-v0.2.2-preview.1775586717.26498
        // (4913c1e533c872a0712ba1c25b3104fd470aacc2), exact v1-v3
        // vectors from codexDirectForwardCursor.ts.
        'eyJ2IjoxLCJraW5kIjoiY29kZXhGb3J3YXJkIiwiZmlsZVJlbFBhdGgiOiJzZXNzaW9ucy8yMDI2LzAyLzE4L3JvbGxvdXQtMjAyNi0wMi0xOFQwOC0yOC0wNS01NTU1NTU1NS01NTU1LTU1NTUtNTU1NS01NTU1NTU1NTU1NTUuanNvbmwiLCJvZmZzZXRCeXRlcyI6MTIzfQ',
        'eyJ2IjoyLCJraW5kIjoiY29kZXhGb3J3YXJkQXBwU2VydmVyIiwidXBkYXRlZEF0TXMiOjE3MzYwMDAxMDAwMDAsInByZXZpZXdUZXh0IjoiUmVsZWFzZWQgcHJldmlldyJ9',
        'eyJ2IjozLCJraW5kIjoiY29kZXhGb3J3YXJkTWVyZ2VkIiwibGFzdENyZWF0ZWRBdE1zIjoxNzcxNDAzMjg1MDAwLCJsYXN0SWQiOiJjb2RleDpzZXNzaW9ucy8yMDI2LzAyLzE4L3JvbGxvdXQtMjAyNi0wMi0xOFQwOC0yOC0wNS01NTU1NTU1NS01NTU1LTU1NTUtNTU1NS01NTU1NTU1NTU1NTUuanNvbmw6MDAwMDAwMDAwMDAwOjAwMCJ9',
        // Prospective predecessor HEAD
        // 6e6ecb42e7f9ab8607b5710547563bbc9c232728, exact committed
        // codexDirectForwardCursor.ts v5 durable-vector shape.
        'eyJ2Ijo1LCJraW5kIjoiY29kZXhGb3J3YXJkU3RyZWFtVmVjdG9yIiwic3RyZWFtcyI6W3siZmlsZVJlbFBhdGgiOiJzZXNzaW9ucy8yMDI2LzA3LzIzL3JvbGxvdXQtc2Vzc2lvbi5qc29ubCIsIm5leHRPZmZzZXRCeXRlcyI6MTIzLCJzdWJJbmRleCI6MCwiZmluZ2VycHJpbnRPZmZzZXRCeXRlcyI6MTIzLCJmaWxlSWRlbnRpdHkiOiJhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhIiwiY29udGVudEZpbmdlcnByaW50IjoiYmJiYmJiYmJiYmJiYmJiYmJiYmJiYmJiYmJiYmJiYmJiYmJiYmJiYmJiYmJiYmJiYmJiYmJiYmJiYmJiYmJiYiJ9XX0',
      ] as const;

      for (const cursor of provenancePinnedCursors) {
        const result = await readAfterCodexExternalSessionTranscript({
          ...sourceParams(fixture),
          cursor,
          maxBytes: 64 * 1024,
          maxItems: 20,
        });

        expect(result).toMatchObject({
          items: [],
          nextCursor: expect.any(String),
          tailCursor: expect.any(String),
          truncated: true,
          readAfterOutcome: 'gap_or_cursor_expired',
        });
        expect(decodeCursorRecord(result.tailCursor ?? '').v).toBe(7);
      }

      const currentPage = await pageCodexExternalSessionTranscript({
        ...sourceParams(fixture),
        direction: 'older',
        maxBytes: 64 * 1024,
        maxItems: 20,
      });
      if (!currentPage.tailCursor) throw new Error('Expected a current Codex tail cursor');
      // An unrecognized cursor version must never have its offsets reused,
      // even when every other field matches the current anchored vector.
      const priorUnanchoredCursor = encodeCursorRecord({
        ...decodeCursorRecord(currentPage.tailCursor),
        v: 6,
      });
      await expect(readAfterCodexExternalSessionTranscript({
        ...sourceParams(fixture),
        cursor: priorUnanchoredCursor,
        maxBytes: 64 * 1024,
        maxItems: 20,
      })).resolves.toMatchObject({
        items: [],
        nextCursor: expect.any(String),
        tailCursor: expect.any(String),
        truncated: true,
        readAfterOutcome: 'gap_or_cursor_expired',
      });
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it('explicitly resets provenance-pinned released and unrecognized backward cursors, then writes anchored v5', async () => {
    const fixture = await createFixture();
    try {
      await writeFile(
        join(
          fixture.dayDir,
          `rollout-2026-07-23T08-00-00-${fixture.remoteSessionId}.jsonl`,
        ),
        rollout({
          remoteSessionId: fixture.remoteSessionId,
          timestamp: '2026-07-23T08:00:00.000Z',
          messages: ['first page', 'second page'],
        }),
        'utf8',
      );
      const provenancePinnedCursors = [
        // cli-v0.2.1 (b1d15a8a9c241737d1ca9b167459901e6259173a) and
        // cli-v0.2.2-preview.1775586717.26498
        // (4913c1e533c872a0712ba1c25b3104fd470aacc2), exact v2
        // pageCodexTranscript.ts backward-cursor shape.
        'eyJ2IjoyLCJraW5kIjoiY29kZXhCYWNrd2FyZE1lcmdlZCIsImVuZEluZGV4IjoxN30',
        // Prospective predecessor HEAD
        // 6e6ecb42e7f9ab8607b5710547563bbc9c232728, exact committed
        // codexDirectTranscriptBackwardCursor.ts v3 vector shape.
        'eyJ2IjozLCJraW5kIjoiY29kZXhCYWNrd2FyZFN0cmVhbVZlY3RvciIsInN0cmVhbXMiOlt7ImZpbGVSZWxQYXRoIjoic2Vzc2lvbnMvMjAyNi8wNy8yMy9yb2xsb3V0LXNlc3Npb24uanNvbmwiLCJlbmRPZmZzZXRCeXRlcyI6MzIxfV19',
      ] as const;

      for (const cursor of provenancePinnedCursors) {
        const result = await pageCodexExternalSessionTranscript({
          ...sourceParams(fixture),
          direction: 'older',
          cursor,
          maxBytes: 64 * 1024,
          maxItems: 1,
        });

        expect(result).toMatchObject({
          items: [],
          nextCursor: null,
          tailCursor: expect.any(String),
          hasMore: false,
          truncated: true,
        });
        expect(decodeCursorRecord(result.tailCursor ?? '').v).toBe(7);
      }

      const currentPage = await pageCodexExternalSessionTranscript({
        ...sourceParams(fixture),
        direction: 'older',
        maxBytes: 64 * 1024,
        maxItems: 1,
      });
      expect(currentPage.nextCursor).not.toBeNull();
      expect(decodeCursorRecord(currentPage.nextCursor ?? '').v).toBe(5);

      const priorUnanchoredCursor = encodeCursorRecord({
        ...decodeCursorRecord(currentPage.nextCursor ?? ''),
        v: 4,
      });
      await expect(pageCodexExternalSessionTranscript({
        ...sourceParams(fixture),
        direction: 'older',
        cursor: priorUnanchoredCursor,
        maxBytes: 64 * 1024,
        maxItems: 1,
      })).resolves.toMatchObject({
        items: [],
        nextCursor: null,
        tailCursor: expect.any(String),
        hasMore: false,
        truncated: true,
      });
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it('rejects a v7 cursor with one current rollout stream omitted before a canonical reread', async () => {
    const fixture = await createFixture();
    try {
      for (const [time, message] of [
        ['08-00-00', 'first stream history'],
        ['09-00-00', 'second stream history'],
      ] as const) {
        await writeFile(
          join(
            fixture.dayDir,
            `rollout-2026-07-23T${time}-${fixture.remoteSessionId}.jsonl`,
          ),
          rollout({
            remoteSessionId: fixture.remoteSessionId,
            timestamp: `2026-07-23T${time.replaceAll('-', ':')}.000Z`,
            messages: [message],
          }),
          'utf8',
        );
      }
      const firstPage = await pageCodexExternalSessionTranscript({
        ...sourceParams(fixture),
        direction: 'older',
        maxBytes: 64 * 1024,
        maxItems: 20,
      });
      if (!firstPage.tailCursor) throw new Error('Expected a multi-stream tail cursor');

      const cursorRecord = decodeCursorRecord(firstPage.tailCursor);
      const streams = Array.isArray(cursorRecord.streams) ? cursorRecord.streams : [];
      expect(streams).toHaveLength(2);
      const forgedCursor = encodeCursorRecord({
        ...cursorRecord,
        streams: streams.slice(0, 1),
      });

      await expect(readAfterCodexExternalSessionTranscript({
        ...sourceParams(fixture),
        cursor: forgedCursor,
        maxBytes: 64 * 1024,
        maxItems: 20,
      })).resolves.toMatchObject({
        items: [],
        truncated: true,
        readAfterOutcome: 'gap_or_cursor_expired',
      });
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it('keeps exact path continuity when cursor stream membership is reordered', async () => {
    const fixture = await createFixture();
    try {
      const files = [
        join(
          fixture.dayDir,
          `rollout-2026-07-23T08-00-00-${fixture.remoteSessionId}.jsonl`,
        ),
        join(
          fixture.dayDir,
          `rollout-2026-07-23T09-00-00-${fixture.remoteSessionId}.jsonl`,
        ),
      ];
      for (const [index, file] of files.entries()) {
        await writeFile(file, rollout({
          remoteSessionId: fixture.remoteSessionId,
          timestamp: `2026-07-23T${index === 0 ? '08' : '09'}:00:00.000Z`,
          messages: [`initial stream ${index + 1}`],
        }), 'utf8');
      }
      const initial = await pageCodexExternalSessionTranscript({
        ...sourceParams(fixture),
        direction: 'older',
        maxBytes: 64 * 1024,
        maxItems: 20,
      });
      if (!initial.tailCursor) throw new Error('Expected a multi-stream tail cursor');
      const cursorRecord = decodeCursorRecord(initial.tailCursor);
      const streams = Array.isArray(cursorRecord.streams) ? cursorRecord.streams : [];
      expect(streams).toHaveLength(2);
      const reorderedCursor = encodeCursorRecord({
        ...cursorRecord,
        streams: [...streams].reverse(),
      });

      await appendFile(files[0]!, jsonl({
        type: 'response_item',
        timestamp: '2026-07-23T10:00:00.000Z',
        payload: {
          type: 'message',
          role: 'assistant',
          content: [{ type: 'output_text', text: 'first path append' }],
        },
      }));
      await appendFile(files[1]!, jsonl({
        type: 'response_item',
        timestamp: '2026-07-23T10:00:01.000Z',
        payload: {
          type: 'message',
          role: 'assistant',
          content: [{ type: 'output_text', text: 'second path append' }],
        },
      }));

      const after = await readAfterCodexExternalSessionTranscript({
        ...sourceParams(fixture),
        cursor: reorderedCursor,
        maxBytes: 64 * 1024,
        maxItems: 20,
      });
      expect(after.readAfterOutcome).toBeUndefined();
      expect(after.items.map((item) => (
        item.raw.content.type === 'codex'
          && item.raw.content.data.type === 'message'
          ? item.raw.content.data.message
          : null
      ))).toEqual(['first path append', 'second path append']);
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it('recovers exact membership growth but keeps prior-stream replacement terminal', async () => {
    const fixture = await createFixture();
    try {
      const firstFile = join(
        fixture.dayDir,
        `rollout-2026-07-23T08-00-00-${fixture.remoteSessionId}.jsonl`,
      );
      await writeFile(firstFile, rollout({
        remoteSessionId: fixture.remoteSessionId,
        timestamp: '2026-07-23T08:00:00.000Z',
        messages: ['first stream message'],
      }), 'utf8');
      const firstPage = await pageCodexExternalSessionTranscript({
        ...sourceParams(fixture),
        direction: 'older',
        maxBytes: 64 * 1024,
        maxItems: 20,
      });
      if (!firstPage.tailCursor) throw new Error('Expected a tail cursor');

      await writeFile(
        join(
          fixture.dayDir,
          `rollout-2026-07-23T09-00-00-${fixture.remoteSessionId}.jsonl`,
        ),
        rollout({
          remoteSessionId: fixture.remoteSessionId,
          timestamp: '2026-07-23T09:00:00.000Z',
          messages: ['new additive stream message'],
        }),
        'utf8',
      );

      const after = await readAfterCodexExternalSessionTranscript({
        ...sourceParams(fixture),
        cursor: firstPage.tailCursor,
        maxBytes: 64 * 1024,
        maxItems: 20,
      });

      expect(after).toMatchObject({
        items: [],
        truncated: true,
        tailCursor: expect.any(String),
        readAfterOutcome: 'gap_or_cursor_expired',
      });
      expect(after.nextCursor).not.toBe(firstPage.tailCursor);

      await writeFile(firstFile, rollout({
        remoteSessionId: fixture.remoteSessionId,
        timestamp: '2026-07-23T08:00:00.000Z',
        messages: ['destructively replaced first stream'],
      }), 'utf8');
      await expect(readAfterCodexExternalSessionTranscript({
        ...sourceParams(fixture),
        cursor: firstPage.tailCursor,
        maxBytes: 64 * 1024,
        maxItems: 20,
      })).resolves.toMatchObject({
        items: [],
        truncated: true,
        readAfterOutcome: 'source_replaced',
      });
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it('treats a root-family child with a root-named rollout file as additive membership exactly once', async () => {
    const fixture = await createFixture();
    const childThreadId = '22222222-2222-2222-2222-222222222222';
    try {
      await writeFile(
        join(
          fixture.dayDir,
          `rollout-2026-07-23T08-00-00-${fixture.remoteSessionId}.jsonl`,
        ),
        [
          jsonl({
            type: 'session_meta',
            timestamp: '2026-07-23T08:00:00.000Z',
            payload: {
              id: fixture.remoteSessionId,
              timestamp: '2026-07-23T08:00:00.000Z',
              cwd: '/repo/codex-transcript-cursor',
            },
          }),
          jsonl({
            type: 'event_msg',
            timestamp: '2026-07-23T08:00:01.000Z',
            payload: {
              type: 'collab_agent_spawn_end',
              new_thread_id: childThreadId,
              new_agent_nickname: 'Child',
              new_agent_role: 'explorer',
              prompt: 'inspect the repo',
            },
          }),
        ].join(''),
        'utf8',
      );
      const initial = await pageCodexExternalSessionTranscript({
        ...sourceParams(fixture),
        direction: 'older',
        maxBytes: 64 * 1024,
        maxItems: 20,
      });
      if (!initial.tailCursor) throw new Error('Expected an initial tail cursor');

      await writeFile(
        join(
          fixture.dayDir,
          `rollout-2026-07-23T09-00-00-${fixture.remoteSessionId}.jsonl`,
        ),
        rollout({
          remoteSessionId: childThreadId,
          rootSessionId: fixture.remoteSessionId,
          timestamp: '2026-07-23T09:00:00.000Z',
          messages: ['mislabeled child output'],
        }),
        'utf8',
      );

      await expect(readAfterCodexExternalSessionTranscript({
        ...sourceParams(fixture),
        cursor: initial.tailCursor,
        maxBytes: 64 * 1024,
        maxItems: 20,
      })).resolves.toMatchObject({
        items: [],
        truncated: true,
        readAfterOutcome: 'gap_or_cursor_expired',
      });

      const canonicalPage = await pageCodexExternalSessionTranscript({
        ...sourceParams(fixture),
        direction: 'older',
        maxBytes: 64 * 1024,
        maxItems: 20,
      });
      expect(canonicalPage.items.filter((item) => readTranscriptItemMessage(item) === 'mislabeled child output'))
        .toHaveLength(1);
      expect(canonicalPage.items).toEqual(expect.arrayContaining([
        expect.objectContaining({ sidechainId: childThreadId }),
      ]));
      // The parent `SubAgent` tool call keyed on the child thread id is what makes the
      // child rows render under their spawn, so it is asserted rather than tolerated.
      expect(canonicalPage.items.map((item) => (item.raw as Readonly<{
        content?: Readonly<{ data?: Readonly<{ type?: unknown; name?: unknown; callId?: unknown }> }>;
      }>).content?.data)).toEqual(expect.arrayContaining([
        expect.objectContaining({ type: 'tool-call', name: 'SubAgent', callId: childThreadId }),
      ]));
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });


  it('includes a sidechain whose spawn falls after the former bounded content scan', async () => {
    const fixture = await createFixture();
    const childThreadId = '33333333-3333-3333-3333-333333333333';
    try {
      const rootRolloutPath = join(
        fixture.dayDir,
        `rollout-2026-07-23T08-00-00-${fixture.remoteSessionId}.jsonl`,
      );
      const metadataBeforeSpawn = Array.from({ length: 513 }, () => jsonl({
        type: 'session_meta',
        timestamp: '2026-07-23T08:00:00.000Z',
        payload: {
          id: fixture.remoteSessionId,
          timestamp: '2026-07-23T08:00:00.000Z',
          cwd: '/repo/codex-transcript-cursor',
          padding: 'x'.repeat(3 * 1024),
        },
      }));
      await writeFile(
        rootRolloutPath,
        [
          ...metadataBeforeSpawn,
          jsonl({
            type: 'event_msg',
            timestamp: '2026-07-23T08:00:01.000Z',
            payload: {
              type: 'collab_agent_spawn_end',
              new_thread_id: childThreadId,
              new_agent_nickname: 'Late child',
              new_agent_role: 'explorer',
              prompt: 'inspect the repo',
            },
          }),
        ].join(''),
        'utf8',
      );
      const childRolloutPath = join(fixture.dayDir, 'rollout-late-child.jsonl');
      await writeFile(
        childRolloutPath,
        rollout({
          remoteSessionId: childThreadId,
          rootSessionId: fixture.remoteSessionId,
          timestamp: '2026-07-23T08:00:02.000Z',
          messages: ['late sidechain output'],
        }),
        'utf8',
      );

      const page = await pageCodexExternalSessionTranscript({
        ...sourceParams(fixture),
        direction: 'older',
        maxBytes: 4 * 1024 * 1024,
        maxItems: 20,
      });

      expect(page.items).toEqual(expect.arrayContaining([
        expect.objectContaining({
          sidechainId: childThreadId,
          raw: expect.objectContaining({
            content: expect.objectContaining({
              data: expect.objectContaining({ message: 'late sidechain output' }),
            }),
          }),
        }),
      ]));
      if (!page.tailCursor) throw new Error('Expected a root-family tail cursor');
      const cursor = decodeCursorRecord(page.tailCursor);
      expect(cursor.streams).toEqual(expect.arrayContaining([
        expect.objectContaining({
          fileRelPath: expect.stringContaining('rollout-late-child.jsonl'),
        }),
      ]));
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it('reports recoverable membership growth for a delayed child and discovers it through a canonical reread', async () => {
    const fixture = await createFixture();
    const childThreadId = '22222222-2222-2222-2222-222222222222';
    try {
      await writeFile(
        join(
          fixture.dayDir,
          `rollout-2026-07-23T08-00-00-${fixture.remoteSessionId}.jsonl`,
        ),
        [
          jsonl({
            type: 'session_meta',
            timestamp: '2026-07-23T08:00:00.000Z',
            payload: {
              id: fixture.remoteSessionId,
              timestamp: '2026-07-23T08:00:00.000Z',
              cwd: '/repo/codex-transcript-cursor',
            },
          }),
          jsonl({
            type: 'event_msg',
            timestamp: '2026-07-23T08:00:01.000Z',
            payload: {
              type: 'collab_agent_spawn_end',
              new_thread_id: childThreadId,
              new_agent_nickname: 'Child',
              new_agent_role: 'explorer',
              prompt: 'inspect the repo',
            },
          }),
        ].join(''),
        'utf8',
      );
      const initialPage = await pageCodexExternalSessionTranscript({
        ...sourceParams(fixture),
        direction: 'older',
        maxBytes: 64 * 1024,
        maxItems: 20,
      });
      if (!initialPage.tailCursor) throw new Error('Expected a released tail cursor');

      await writeFile(
        join(fixture.dayDir, 'rollout-child-thread.jsonl'),
        rollout({
          remoteSessionId: childThreadId,
          rootSessionId: fixture.remoteSessionId,
          timestamp: '2026-07-23T08:00:02.000Z',
          messages: ['delayed child output'],
        }),
        'utf8',
      );

      const reset = await readAfterCodexExternalSessionTranscript({
        ...sourceParams(fixture),
        cursor: initialPage.tailCursor,
        maxBytes: 64 * 1024,
        maxItems: 20,
      });

      expect(reset).toMatchObject({
        items: [],
        truncated: true,
        readAfterOutcome: 'gap_or_cursor_expired',
      });

      const canonicalPage = await pageCodexExternalSessionTranscript({
        ...sourceParams(fixture),
        direction: 'older',
        maxBytes: 64 * 1024,
        maxItems: 20,
      });
      // The canonical projection emits the pair: the parent `SubAgent` tool call whose
      // tool id is the child thread, then the child row carrying that same id as its
      // `sidechainId`. Both rows are the contract, in that order.
      expect(canonicalPage.items).toMatchObject([
        {
          sidechainId: null,
          raw: {
            content: {
              data: {
                type: 'tool-call',
                name: 'SubAgent',
                callId: childThreadId,
              },
            },
          },
        },
        {
          sidechainId: childThreadId,
          raw: {
            content: {
              data: {
                type: 'message',
                message: 'delayed child output',
                sidechainId: childThreadId,
              },
            },
          },
        },
      ]);
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it('stops paging once an exhausted scan returned every projected row behind a non-transcript prefix', async () => {
    const fixture = await createFixture();
    try {
      const filePath = join(
        fixture.dayDir,
        `rollout-2026-07-23T08-00-00-${fixture.remoteSessionId}.jsonl`,
      );
      const nonTranscriptPrefix = [
        jsonl({
          type: 'session_meta',
          timestamp: '2026-07-23T08:00:00.000Z',
          payload: {
            id: fixture.remoteSessionId,
            timestamp: '2026-07-23T08:00:00.000Z',
            cwd: '/repo/codex-transcript-cursor',
          },
        }),
        jsonl({
          type: 'turn_context',
          timestamp: '2026-07-23T08:00:01.000Z',
          payload: { cwd: '/repo/codex-transcript-cursor', notes: 'c'.repeat(8 * 1024) },
        }),
        jsonl({
          type: 'response_item',
          timestamp: '2026-07-23T08:00:02.000Z',
          payload: {
            type: 'message',
            role: 'user',
            content: [{
              type: 'input_text',
              text: `<environment_context>${'e'.repeat(8 * 1024)}</environment_context>`,
            }],
          },
        }),
      ].join('');
      const visibleTexts = ['visible 1', 'visible 2', 'visible 3', 'visible 4', 'visible 5', 'visible 6'];
      const projectableTail = visibleTexts.map((text, index) => jsonl({
        type: 'response_item',
        timestamp: new Date(Date.parse('2026-07-23T08:00:03.000Z') + (index * 1_000)).toISOString(),
        payload: {
          type: 'message',
          role: 'assistant',
          content: [{ type: 'output_text', text }],
        },
      })).join('');
      await writeFile(filePath, `${nonTranscriptPrefix}${projectableTail}`, 'utf8');
      expect(Buffer.byteLength(nonTranscriptPrefix, 'utf8')).toBeGreaterThan(16 * 1024);

      const exhausted = await pageCodexExternalSessionTranscript({
        ...sourceParams(fixture),
        direction: 'older',
        maxBytes: 512 * 1024,
        maxItems: 200,
      });

      expect(exhausted.items.map((item) => transcriptItemText(item))).toEqual(visibleTexts);
      expect(exhausted).toMatchObject({
        hasMore: false,
        nextCursor: null,
        truncated: false,
        tailCursor: expect.any(String),
      });

      // An equally exhausted scan that had to drop an older projected row still has more to page.
      const budgeted = await pageCodexExternalSessionTranscript({
        ...sourceParams(fixture),
        direction: 'older',
        maxBytes: 512 * 1024,
        maxItems: 5,
      });
      expect(budgeted.items.map((item) => transcriptItemText(item))).toEqual(visibleTexts.slice(1));
      expect(budgeted).toMatchObject({
        hasMore: true,
        nextCursor: expect.any(String),
        truncated: false,
      });

      const continued = await pageCodexExternalSessionTranscript({
        ...sourceParams(fixture),
        direction: 'older',
        cursor: budgeted.nextCursor ?? '',
        maxBytes: 512 * 1024,
        maxItems: 5,
      });
      expect(continued.items.map((item) => transcriptItemText(item))).toEqual([visibleTexts[0]]);
      expect(continued).toMatchObject({ hasMore: false, nextCursor: null });
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it('returns a typed truncated reset when an older-page stream is physically replaced', async () => {
    const fixture = await createFixture();
    try {
      const filePath = join(
        fixture.dayDir,
        `rollout-2026-07-23T08-00-00-${fixture.remoteSessionId}.jsonl`,
      );
      await writeFile(filePath, rollout({
        remoteSessionId: fixture.remoteSessionId,
        timestamp: '2026-07-23T08:00:00.000Z',
        messages: ['oldest', 'middle', 'newest'],
      }), 'utf8');
      const firstPage = await pageCodexExternalSessionTranscript({
        ...sourceParams(fixture),
        direction: 'older',
        maxBytes: 64 * 1024,
        maxItems: 1,
      });
      if (!firstPage.nextCursor) throw new Error('Expected an older-page cursor');

      const replacement = `${filePath}.replacement`;
      await writeFile(replacement, rollout({
        remoteSessionId: fixture.remoteSessionId,
        timestamp: '2026-07-23T08:00:00.000Z',
        messages: ['replacement content'],
      }), 'utf8');
      await rm(filePath);
      await rename(replacement, filePath);

      const continued = await pageCodexExternalSessionTranscript({
        ...sourceParams(fixture),
        direction: 'older',
        cursor: firstPage.nextCursor,
        maxBytes: 64 * 1024,
        maxItems: 1,
      });

      expect(continued).toMatchObject({
        items: [],
        nextCursor: null,
        hasMore: false,
        truncated: true,
        tailCursor: expect.any(String),
      });
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it('rejects an in-place truncation in both cursor directions', async () => {
    const fixture = await createFixture();
    try {
      const filePath = join(
        fixture.dayDir,
        `rollout-2026-07-23T08-00-00-${fixture.remoteSessionId}.jsonl`,
      );
      const original = largeAppendOrientedRollout({
        remoteSessionId: fixture.remoteSessionId,
        timestamp: '2026-07-23T08:00:00.000Z',
      });
      await writeFile(filePath, original, 'utf8');

      const firstPage = await pageCodexExternalSessionTranscript({
        ...sourceParams(fixture),
        direction: 'older',
        maxBytes: 128 * 1024,
        maxItems: 1,
      });
      if (!firstPage.tailCursor || !firstPage.nextCursor) {
        throw new Error('Expected both transcript cursor directions');
      }

      const before = await stat(filePath);
      await truncate(filePath, Math.trunc(before.size / 2));
      const afterTruncate = await stat(filePath);
      expect([afterTruncate.dev, afterTruncate.ino]).toEqual([before.dev, before.ino]);
      expect(afterTruncate.size).toBeLessThan(before.size);

      const [after, older] = await Promise.all([
        readAfterCodexExternalSessionTranscript({
          ...sourceParams(fixture),
          cursor: firstPage.tailCursor,
          maxBytes: 128 * 1024,
          maxItems: 1,
        }),
        pageCodexExternalSessionTranscript({
          ...sourceParams(fixture),
          direction: 'older',
          cursor: firstPage.nextCursor,
          maxBytes: 128 * 1024,
          maxItems: 1,
        }),
      ]);

      expect.soft(after).toMatchObject({
        items: [],
        truncated: true,
        readAfterOutcome: 'source_replaced',
      });
      expect(older).toMatchObject({
        items: [],
        nextCursor: null,
        hasMore: false,
        truncated: true,
      });
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it.each([
    [
      'sampled prefix',
      'prefix',
      (contents: string) => contents.replace('sampled-prefix-A', 'sampled-prefix-B'),
    ],
    [
      'prior-watermark boundary',
      'boundary',
      (contents: string) => contents.replace(
        'prior-watermark-boundary-X',
        'prior-watermark-boundary-Y',
      ),
    ],
  ] as const)('rejects a same-size %s rewrite in both cursor directions', async (
    _label,
    region,
    mutate,
  ) => {
    const fixture = await createFixture();
    try {
      const filePath = join(
        fixture.dayDir,
        `rollout-2026-07-23T08-00-00-${fixture.remoteSessionId}.jsonl`,
      );
      const original = largeAppendOrientedRollout({
        remoteSessionId: fixture.remoteSessionId,
        timestamp: '2026-07-23T08:00:00.000Z',
      });
      const rewritten = mutate(original);
      expect(Buffer.byteLength(original, 'utf8')).toBeGreaterThan(16 * 1024);
      expect(Buffer.byteLength(rewritten, 'utf8')).toBe(
        Buffer.byteLength(original, 'utf8'),
      );
      expect(rewritten).not.toBe(original);
      await writeFile(filePath, original, 'utf8');

      const firstPage = await pageCodexExternalSessionTranscript({
        ...sourceParams(fixture),
        direction: 'older',
        maxBytes: 128 * 1024,
        maxItems: 1,
      });
      if (!firstPage.tailCursor || !firstPage.nextCursor) {
        throw new Error('Expected both transcript cursor directions');
      }
      const originalBytes = Buffer.from(original, 'utf8');
      const rewrittenBytes = Buffer.from(rewritten, 'utf8');
      const changedByteOffset = originalBytes.findIndex(
        (byte, index) => byte !== rewrittenBytes[index],
      );
      expect(changedByteOffset).toBeGreaterThanOrEqual(0);
      const cursorWatermarks = [
        decodeSingleStreamCursor(firstPage.tailCursor).fingerprintOffsetBytes,
        decodeSingleStreamCursor(firstPage.nextCursor).fingerprintOffsetBytes,
      ];
      expect(cursorWatermarks).toEqual([
        expect.any(Number),
        expect.any(Number),
      ]);
      for (const watermark of cursorWatermarks) {
        if (typeof watermark !== 'number') {
          throw new Error('Expected a numeric cursor fingerprint watermark');
        }
        if (region === 'prefix') {
          expect(changedByteOffset).toBeLessThan(4 * 1024);
        } else {
          expect(changedByteOffset).toBeGreaterThanOrEqual(watermark - 4 * 1024);
          expect(changedByteOffset).toBeLessThan(watermark);
        }
      }

      const before = await stat(filePath);
      await writeFile(filePath, rewritten, 'utf8');
      const afterRewrite = await stat(filePath);
      expect([afterRewrite.dev, afterRewrite.ino]).toEqual([before.dev, before.ino]);

      const [after, older] = await Promise.all([
        readAfterCodexExternalSessionTranscript({
          ...sourceParams(fixture),
          cursor: firstPage.tailCursor,
          maxBytes: 128 * 1024,
          maxItems: 1,
        }),
        pageCodexExternalSessionTranscript({
          ...sourceParams(fixture),
          direction: 'older',
          cursor: firstPage.nextCursor,
          maxBytes: 128 * 1024,
          maxItems: 1,
        }),
      ]);

      expect.soft(after).toMatchObject({
        items: [],
        truncated: true,
        readAfterOutcome: 'source_replaced',
      });
      expect(older).toMatchObject({
        items: [],
        nextCursor: null,
        hasMore: false,
        truncated: true,
      });
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it('continues after a large append-only rollout with an unsampled interior', async () => {
    const fixture = await createFixture();
    try {
      const filePath = join(
        fixture.dayDir,
        `rollout-2026-07-23T08-00-00-${fixture.remoteSessionId}.jsonl`,
      );
      const original = largeAppendOrientedRollout({
        remoteSessionId: fixture.remoteSessionId,
        timestamp: '2026-07-23T08:00:00.000Z',
      });
      expect(Buffer.byteLength(original, 'utf8')).toBeGreaterThan(16 * 1024);
      await writeFile(filePath, original, 'utf8');

      const initial = await pageCodexExternalSessionTranscript({
        ...sourceParams(fixture),
        direction: 'older',
        maxBytes: 128 * 1024,
        maxItems: 20,
      });
      if (!initial.tailCursor) throw new Error('Expected a large-rollout tail cursor');
      expect(
        decodeSingleStreamCursor(initial.tailCursor).fingerprintOffsetBytes,
      ).toBeGreaterThan(16 * 1024);

      await appendFile(filePath, jsonl({
        type: 'response_item',
        timestamp: '2026-07-23T08:00:05.000Z',
        payload: {
          type: 'message',
          role: 'assistant',
          content: [{ type: 'output_text', text: 'append-only continuation' }],
        },
      }));

      const continued = await readAfterCodexExternalSessionTranscript({
        ...sourceParams(fixture),
        cursor: initial.tailCursor,
        maxBytes: 64 * 1024,
        maxItems: 20,
      });

      expect(continued).toMatchObject({
        items: [{
          sidechainId: null,
          raw: {
            content: {
              data: {
                message: 'append-only continuation',
              },
            },
          },
        }],
        nextCursor: expect.any(String),
        tailCursor: expect.any(String),
        truncated: false,
      });
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it('rejects a forged same-line continuation that skips past the actual projected record count', async () => {
    const fixture = await createFixture();
    try {
      const filePath = join(
        fixture.dayDir,
        `rollout-2026-07-23T08-00-00-${fixture.remoteSessionId}.jsonl`,
      );
      await writeFile(filePath, rollout({
        remoteSessionId: fixture.remoteSessionId,
        timestamp: '2026-07-23T08:00:00.000Z',
        messages: ['before tail'],
      }), 'utf8');
      const initial = await pageCodexExternalSessionTranscript({
        ...sourceParams(fixture),
        direction: 'older',
        maxBytes: 64 * 1024,
        maxItems: 20,
      });
      if (!initial.tailCursor) throw new Error('Expected an initial tail cursor');

      const lineStartOffsetBytes = (await stat(filePath)).size;
      await appendFile(filePath, jsonl({
        type: 'response_item',
        timestamp: '2026-07-23T08:00:02.000Z',
        payload: {
          type: 'message',
          role: 'assistant',
          content: [{ type: 'output_text', text: 'one projected record' }],
        },
      }));
      const advanced = await readAfterCodexExternalSessionTranscript({
        ...sourceParams(fixture),
        cursor: initial.tailCursor,
        maxBytes: 64 * 1024,
        maxItems: 1,
      });
      expect(advanced.items).toHaveLength(1);
      if (!advanced.nextCursor) throw new Error('Expected an advanced cursor');

      const advancedRecord = decodeCursorRecord(advanced.nextCursor);
      const streams = Array.isArray(advancedRecord.streams)
        ? advancedRecord.streams
        : [];
      const forgedCursor = encodeCursorRecord({
        ...advancedRecord,
        streams: streams.map((entry) => (
          entry && typeof entry === 'object' && !Array.isArray(entry)
            ? {
                ...(entry as Record<string, unknown>),
                nextOffsetBytes: lineStartOffsetBytes,
                subIndex: 1,
                // Exercise the record-count fence independently of the newer
                // optional semantic facts at the original, later watermark.
                semanticState: undefined,
              }
            : entry
        )),
      });

      await expect(readAfterCodexExternalSessionTranscript({
        ...sourceParams(fixture),
        cursor: forgedCursor,
        maxBytes: 64 * 1024,
        maxItems: 1,
      })).resolves.toMatchObject({
        items: [],
        truncated: true,
        readAfterOutcome: 'source_replaced',
      });

      await expect(readAfterCodexExternalSessionTranscript({
        ...sourceParams(fixture),
        cursor: advanced.nextCursor,
        maxBytes: 64 * 1024,
        maxItems: 1,
      })).resolves.toMatchObject({
        items: [],
        truncated: false,
        readAfterOutcome: 'already_current',
      });
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it('reports complete rollout-stream loss as unavailable instead of restarting history', async () => {
    const fixture = await createFixture();
    try {
      const filePath = join(
        fixture.dayDir,
        `rollout-2026-07-23T08-00-00-${fixture.remoteSessionId}.jsonl`,
      );
      await writeFile(filePath, rollout({
        remoteSessionId: fixture.remoteSessionId,
        timestamp: '2026-07-23T08:00:00.000Z',
        messages: ['first', 'second'],
      }), 'utf8');
      const firstPage = await pageCodexExternalSessionTranscript({
        ...sourceParams(fixture),
        direction: 'older',
        maxBytes: 64 * 1024,
        maxItems: 1,
      });
      if (!firstPage.tailCursor || !firstPage.nextCursor) {
        throw new Error('Expected both transcript cursor directions');
      }
      await rm(filePath);

      const after = await readAfterCodexExternalSessionTranscript({
          ...sourceParams(fixture),
          cursor: firstPage.tailCursor,
          maxBytes: 64 * 1024,
          maxItems: 1,
        });
      await expect(pageCodexExternalSessionTranscript({
          ...sourceParams(fixture),
          direction: 'older',
          cursor: firstPage.nextCursor,
          maxBytes: 64 * 1024,
          maxItems: 1,
        })).rejects.toBeInstanceOf(CodexExternalTranscriptSourceUnavailableError);

      expect(after).toEqual({
        items: [],
        nextCursor: null,
        tailCursor: null,
        truncated: false,
        readAfterOutcome: 'source_unavailable',
      });
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it('applies one UTF-8 maxBytes budget across the complete rollout stream set', async () => {
    const fixture = await createFixture();
    try {
      for (const [time, message] of [
        ['08-00-00', '🙂'.repeat(120)],
        ['09-00-00', '🚀'.repeat(120)],
      ] as const) {
        await writeFile(
          join(fixture.dayDir, `rollout-2026-07-23T${time}-${fixture.remoteSessionId}.jsonl`),
          rollout({
            remoteSessionId: fixture.remoteSessionId,
            timestamp: `2026-07-23T${time.replaceAll('-', ':')}.000Z`,
            messages: [message],
          }),
          'utf8',
        );
      }
      const complete = await pageCodexExternalSessionTranscript({
        ...sourceParams(fixture),
        direction: 'older',
        maxBytes: 64 * 1024,
        maxItems: 20,
      });
      expect(complete.items).toHaveLength(2);
      const aggregateBudget = complete.items.reduce(
        (sum, item) => sum + JSON.stringify(item).length,
        0,
      );

      const bounded = await pageCodexExternalSessionTranscript({
        ...sourceParams(fixture),
        direction: 'older',
        maxBytes: aggregateBudget,
        maxItems: 20,
      });

      expect(bounded.items).toHaveLength(1);
      expect(
        bounded.items.reduce(
          (sum, item) => sum + Buffer.byteLength(JSON.stringify(item), 'utf8'),
          0,
        ),
      ).toBeLessThanOrEqual(aggregateBudget);
      expect(bounded).toMatchObject({
        hasMore: true,
        nextCursor: expect.any(String),
        truncated: false,
      });
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });
});
