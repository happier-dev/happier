import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { zstdCompressSync } from 'node:zlib';

import { openSqliteDatabaseSync } from '@happier-dev/plugin-sdk/fs';
import { describe, expect, it } from 'vitest';

import { pageCodexNativeTranscript } from './nativeTranscript.js';
import { pageCodexExternalSessionTranscript } from './transcriptSource.js';

// Boundary: the native app-server JSON-RPC client. Paging, projection and the
// unsupported-record diagnostic below it are the real owner code.
function nativeClient(items: Record<string, unknown>[], timestamp: (index: number) => number | null = index => index + 1) {
  return {
    request: async (method: string, value: unknown) => {
      if (method !== 'thread/items/list') throw new Error(`unexpected ${method}`);
      const args = value as { sortDirection: string; limit: number };
      const ordered = items.map((item, index) => ({ turnId: 'turn', item, startedAtMs: timestamp(index), completedAtMs: timestamp(index) }));
      if (args.sortDirection === 'desc') ordered.reverse();
      const data = ordered.slice(0, args.limit);
      return { data, nextCursor: null, backwardsCursor: data.length ? 'head' : null };
    },
  };
}

describe('pageCodexNativeTranscript', () => {
  it('preserves native user client ids without conflating repeated prompt text', async () => {
    const client = nativeClient([
      { id: 'first', type: 'userMessage', clientId: 'outbound-first', content: [{ type: 'text', text: 'repeat this prompt' }] },
      { id: 'second', type: 'userMessage', client_id: 'outbound-second', content: [{ type: 'text', text: 'repeat this prompt' }] },
      { id: 'missing', type: 'userMessage', content: [{ type: 'text', text: 'repeat this prompt' }] },
      { id: 'nullable', type: 'userMessage', clientId: null, content: [{ type: 'text', text: 'repeat this prompt' }] },
    ]);
    const page = await pageCodexNativeTranscript({ client, home: '/codex-home', remoteSessionId: 'thread-1',
      direction: 'older', maxItems: 50, maxBytes: 512 * 1024 });
    const nativeIds = ['first', 'second', 'missing', 'nullable'].map(id =>
      `codex:native:thread-1:${JSON.stringify(['turn', id])}:0`);
    expect(page.items.map(item => item.id)).toEqual(nativeIds);
    expect(page.items.map(item => item.localId)).toEqual([
      'outbound-first', 'outbound-second', nativeIds[2], nativeIds[3],
    ]);
    expect(page.items.map(item => item.raw)).toEqual(Array.from({ length: 4 }, () => ({
      role: 'user', content: { type: 'text', text: 'repeat this prompt' },
    })));
  });

  it('keeps untimed content without reporting an epoch timestamp', async () => {
    const page = await pageCodexNativeTranscript({
      client: nativeClient([
        { id: 'question', type: 'userMessage', content: [{ type: 'text', text: 'question' }] },
        { id: 'reply', type: 'agentMessage', text: 'answer' },
      ], index => index === 0 ? null : 2),
      home: '/codex-home', remoteSessionId: 'thread-1', direction: 'older', maxItems: 50, maxBytes: 512 * 1024,
    });
    expect(page.items).toMatchObject([
      { raw: { role: 'user', content: { text: 'question' } } },
      { createdAtMs: 2, raw: { role: 'agent' } },
    ]);
    expect(page.items[0]).not.toHaveProperty('createdAtMs');
  });

  it('uses the recorded native date without requiring every readable item to have one', async () => {
    const sqliteHome = mkdtempSync(join(tmpdir(), 'happier-codex-native-history-'));
    try {
      const database = openSqliteDatabaseSync(join(sqliteHome, 'thread_history_1.sqlite'));
      try {
        database.exec(`
          CREATE TABLE thread_items (
            thread_id TEXT, turn_id TEXT, item_id TEXT, created_at_ms INTEGER,
            PRIMARY KEY (thread_id, turn_id, item_id)
          );
          INSERT INTO thread_items VALUES ('thread-1', 'turn', 'dated', 1234);
          INSERT INTO thread_items VALUES ('another-thread', 'turn', 'untimed', 5678);
        `);
      } finally {
        database.close();
      }
      const page = await pageCodexNativeTranscript({
        client: nativeClient([
          { id: 'dated', type: 'userMessage', content: [{ type: 'text', text: 'question' }] },
          { id: 'untimed', type: 'agentMessage', text: 'answer' },
        ], () => null),
        home: '/codex-home', sqliteHome, remoteSessionId: 'thread-1',
        direction: 'older', maxItems: 50, maxBytes: 512 * 1024,
      });
      expect(page.items).toMatchObject([
        { createdAtMs: 1234, raw: { role: 'user', content: { text: 'question' } } },
        { raw: { role: 'agent', content: { data: { message: 'answer' } } } },
      ]);
      expect(page.items[1]).not.toHaveProperty('createdAtMs');
    } finally {
      rmSync(sqliteHome, { recursive: true, force: true });
    }
  });

  it('dates the active continuation and its compressed history base within the recorded prefix', async () => {
    const home = mkdtempSync(join(tmpdir(), 'happier-codex-native-lineage-'));
    const logicalId = '019df7d4-a069-7480-9e09-9ef182d9fd10';
    const headId = '019df7d6-a069-7480-9e09-9ef182d9fd10';
    const ancestorId = '019df7d2-a069-7480-9e09-9ef182d9fd10';
    const ancestorThread = '019df7d0-a069-7480-9e09-9ef182d9fd10';
    const rollout = (payload: unknown) => JSON.stringify({ type: 'session_meta', payload }) + '\n';
    try {
      const sessions = join(home, 'sessions');
      const archive = join(home, 'archived_sessions');
      mkdirSync(sessions);
      mkdirSync(archive);
      const ancestor = rollout({ id: ancestorThread, history_mode: 'paginated', history_base: null });
      const head = join(sessions, `rollout-2026-03-08T10-00-00-${logicalId}_${headId.toUpperCase()}.jsonl`);
      writeFileSync(join(archive, `rollout-2026-03-08T10-00-00-${ancestorThread}_${ancestorId.toUpperCase()}.jsonl.zst`),
        zstdCompressSync(Buffer.from(ancestor)));
      writeFileSync(head, rollout({ id: logicalId, history_mode: 'paginated', forked_from_id: 'another-fork',
        history_base: { thread_id: ancestorId, end_ordinal_exclusive: 11, end_byte_offset: Buffer.byteLength(ancestor) },
      }));
      const state = openSqliteDatabaseSync(join(home, 'state_5.sqlite'));
      try {
        state.exec('CREATE TABLE threads (id TEXT PRIMARY KEY, rollout_path TEXT NOT NULL)');
        state.prepare('INSERT INTO threads VALUES (?, ?)').run(logicalId, head);
      } finally {
        state.close();
      }
      const history = openSqliteDatabaseSync(join(home, 'thread_history_1.sqlite'));
      try {
        history.exec(`
          CREATE TABLE thread_items (
            thread_id TEXT, turn_id TEXT, item_id TEXT, rollout_ordinal INTEGER, created_at_ms INTEGER,
            PRIMARY KEY (thread_id, turn_id, item_id)
          );
        `);
        const add = history.prepare("INSERT INTO thread_items VALUES (?, 'turn', ?, ?, ?)");
        add.run(ancestorId, 'inherited', 10, 1234);
        add.run(ancestorId, 'outside', 11, 2345);
        add.run(headId, 'head', 12, 3456);
        add.run(logicalId, 'head', 12, 4567);
      } finally {
        history.close();
      }
      const page = await pageCodexNativeTranscript({
        client: nativeClient(['inherited', 'head', 'outside'].map(id => ({ id, type: 'agentMessage', text: id })), () => null),
        home, sqliteHome: home, remoteSessionId: logicalId, direction: 'older', maxItems: 50, maxBytes: 512 * 1024,
      });
      expect(page.items).toHaveLength(3);
      expect(page.items.map(item => item.createdAtMs)).toEqual([1234, 3456, undefined]);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it('preserves native subagent activity without inventing child completion', async () => {
    // Codex 0.167 history carries `subAgentActivity` items between ordinary rows.
    const page = await pageCodexNativeTranscript({
      client: nativeClient([
        { id: 'user-1', type: 'userMessage', content: [{ type: 'text', text: 'start' }] },
        { id: 'sub-1', type: 'subAgentActivity', kind: 'started', agentThreadId: 'child-thread' },
        { id: 'reply-1', type: 'agentMessage', text: 'done' },
      ]),
      home: '/codex-home',
      remoteSessionId: 'thread-1',
      direction: 'older',
      maxItems: 50,
      maxBytes: 512 * 1024,
    });

    expect(page.items.map(item => item.raw)).toMatchObject([
      { role: 'user' },
      { role: 'agent', content: { data: { type: 'tool-call', name: 'subAgentActivity', input: { kind: 'started', agentThreadId: 'child-thread' } } } },
      { role: 'agent', content: { data: { type: 'tool-call-result', output: {} } } },
      { role: 'agent' },
    ]);
    expect('diagnostics' in page ? page.diagnostics : undefined).toBeUndefined();
  });
  it.each([
    { type: 'image', url: 'data:image/png;base64,cHJpdmF0ZQ==' },
    { type: 'image', fileId: 'image-file' },
    { type: 'audio', fileId: 'audio-file' },
    { type: 'localAudio', path: '/repo/audio.wav' },
    { type: 'mention', name: 'README', path: '/repo/README.md' },
    { type: 'skill', name: 'review', path: '/repo/SKILL.md' },
  ])('keeps visible native $type user content in external history', async part => {
    const content = [{ type: 'text', text: 'Inspect this', text_elements: [] }, part];
    const page = await pageCodexNativeTranscript({ client: nativeClient([{ id: 'mixed', type: 'userMessage', content }]),
      home: '/codex-home', remoteSessionId: 'thread-1', direction: 'older', maxItems: 50, maxBytes: 512 * 1024 });
    expect(page.items).toHaveLength(1);
    expect(page.items[0]?.raw).toEqual({ role: 'user', content: { type: 'text', text: expect.stringContaining('Inspect this') } });
    expect(JSON.stringify(page.items[0]?.raw)).not.toContain('cHJpdmF0ZQ==');
  });

  it.each(['native', 'rollout'] as const)('pages marker quotations and media in %s history', async reader => {
    const home = mkdtempSync(join(tmpdir(), 'happier-codex-quoted-marker-'));
    const threadId = '019df7d4-a069-7480-9e09-9ef182d9fd10';
    const marker = '<environment_context>';
    const quoted = `The recorder prints "${marker}" here.`;
    const reply = `"${marker}" starts the context record.`;
    const nativeReply = `${reply}\uE200cite\uE202turn4view2\uE201`;
    const image = { type: 'image', url: 'https://example.invalid/diagram.png' };
    const nativeContent = [{ type: 'text', text: quoted }, image];
    const harness = `${marker}\ncwd=/fixture\n</environment_context>`;
    try {
      const sessionDir = join(home, 'sessions', '2026', '03', '08');
      mkdirSync(sessionDir, { recursive: true });
      const rolloutFile = join(sessionDir, `rollout-2026-03-08T10-00-00-${threadId}.jsonl`);
      const message = (role: 'user' | 'assistant', content: unknown[], second: number) => ({
        type: 'response_item', timestamp: `2026-03-08T10:00:0${second}.000Z`, payload: { type: 'message', role, content },
      });
      writeFileSync(rolloutFile, [
        { type: 'session_meta', timestamp: '2026-03-08T10:00:00.000Z', payload: { id: threadId, cwd: '/fixture' } },
        message('user', [{ type: 'input_text', text: quoted }, { type: 'input_image', image_url: image.url }], 1),
        message('user', [{ type: 'input_text', text: harness }], 2),
        message('assistant', [{ type: 'output_text', text: nativeReply }], 3),
      ].map(value => JSON.stringify(value)).join('\n') + '\n');

      const client = nativeClient([
        { id: 'question', type: 'userMessage', content: nativeContent },
        { id: 'context', type: 'userMessage', content: [{ type: 'text', text: harness }] },
        { id: 'reply', type: 'agentMessage', text: nativeReply },
      ]);
      const page = (cursor?: string) => {
        const bounds = { direction: 'older' as const, remoteSessionId: threadId, maxItems: 50, maxBytes: 530, cursor };
        return reader === 'native' ? pageCodexNativeTranscript({ ...bounds, home, client })
          : pageCodexExternalSessionTranscript({ ...bounds, source: { kind: 'codexHome', home: 'user', homePath: home, rolloutPath: rolloutFile },
            env: { CODEX_HOME: home } });
      };
      const newest = await page();
      expect(newest.items.map(item => item.raw)).toMatchObject([
        { role: 'agent', content: { data: { message: reply } } },
      ]);
      expect(newest.nextCursor).toBeTruthy();
      const older = await page(newest.nextCursor!);
      expect(older.items.map(item => item.raw)).toMatchObject([
        { role: 'user', content: { text: expect.stringContaining(quoted) } },
      ]);
      // A rollout page may stop before scanning the session metadata at the head.
      if (older.hasMore) {
        expect(older.nextCursor).toBeTruthy();
        const head = await page(older.nextCursor!);
        expect(head.items).toEqual([]);
        expect(head.hasMore).toBe(false);
      }
    } finally { rmSync(home, { recursive: true, force: true }); }
  });

  it('honors the 0.3 hard byte allowance for an indivisible record', async () => {
    const text = 'long native message'.repeat(100);
    await expect(pageCodexNativeTranscript({ client: nativeClient([{ id: 'large', type: 'userMessage',
      content: [{ type: 'text', text }] }]), home: '/codex-home', remoteSessionId: 'thread-1',
      direction: 'older', maxItems: 50, maxBytes: 64 })).rejects.toThrow('byte budget');
  });

  it('keeps a visible safe placeholder for unknown native content in source order', async () => {
    const page = await pageCodexNativeTranscript({ client: nativeClient([
      { id: 'before', type: 'agentMessage', text: 'before' },
      { id: 'unknown', type: 'future', privatePayload: 'must not disclose' },
      { id: 'after', type: 'agentMessage', text: 'after' },
    ]), home: '/codex-home', remoteSessionId: 'thread-1', direction: 'older', maxItems: 50, maxBytes: 512 * 1024 });
    expect(page.items).toHaveLength(3);
    expect(page.items[1]?.id).toContain('unknown');
    expect(page.items[1]?.raw).toMatchObject({ role: 'agent', content: { type: 'acp', data: { type: 'message' } } });
    expect(JSON.stringify(page.items)).not.toContain('must not disclose');
    expect(page.diagnostics).toEqual([{ code: 'external_sessions_transcript_unsupported_record', severity: 'benign', count: 1, positions: [] }]);
  });

  it('reports unsupported records only on the page that returns their placeholder', async () => {
    const client = nativeClient([
      { id: 'before', type: 'agentMessage', text: 'before' },
      { id: 'unknown', type: 'future', privatePayload: 'must not disclose' },
      { id: 'after', type: 'agentMessage', text: 'after' },
    ]);
    const params = { client, home: '/codex-home', remoteSessionId: 'thread-1', direction: 'older' as const,
      maxItems: 50, maxBytes: 400 };
    const first = await pageCodexNativeTranscript(params);
    expect(first.items).toHaveLength(1);
    expect(first.diagnostics).toBeUndefined();
    const ids = first.items.map(item => item.id);
    let diagnostics = 0;
    let cursor = first.nextCursor;
    while (cursor) {
      const page = await pageCodexNativeTranscript({ ...params, cursor });
      ids.push(...page.items.map(item => item.id));
      diagnostics += page.diagnostics?.reduce((count, item) => count + item.count, 0) ?? 0;
      cursor = page.nextCursor;
    }
    expect(ids).toHaveLength(3);
    expect(new Set(ids).size).toBe(3);
    expect(diagnostics).toBe(1);
  });

});
