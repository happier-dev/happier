import { appendFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { zstdCompressSync } from 'node:zlib';
import { beforeAll, afterAll, afterEach, describe, expect, it, vi } from 'vitest';

import axios from 'axios';
import { openSqliteDatabaseSync } from '@/utils/sqlite/sqliteSync';
import { SessionStoredMessageContentSchema, V2SessionRecordSchema } from '@happier-dev/protocol';
import { importDirectSessionTranscript } from '@/api/directSessions/import/importDirectSessionTranscript';
import { decryptStoredSessionPayload, resolveSessionEncryptionContextFromCredentials } from '@/session/transport/encryption/sessionEncryptionContext';

import { loadDirectSessionTranscriptItems } from '@/api/directSessions/import/loadDirectSessionTranscriptItems';
import { DirectSessionsProviderUnavailableError } from '@/backends/directSessions/providerOps';
import { createCodexAppServerProcessEnv, writeFakeCodexAppServerThreadListScript } from '../appServer/testkit/fakeCodexAppServer';
import { pageCodexTranscript } from './pageCodexTranscript';
import { readAfterCodexTranscript } from './readAfterCodexTranscript';

// Native startup locks are per OS user; keep fixture processes separate from live Agents.
const startupHome = vi.hoisted(() => ({ path: '' }));
vi.mock('node:os', async importOriginal => {
  const actual = await importOriginal<typeof import('node:os')>();
  return { ...actual, userInfo: () => ({ ...actual.userInfo(), homedir: startupHome.path || actual.userInfo().homedir }) };
});
beforeAll(async () => { startupHome.path = await mkdtemp(join(tmpdir(), 'codex-history-startup-test-')); });
afterAll(async () => { await rm(startupHome.path, { recursive: true, force: true }); });

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });

function message(id: string, text: string, role: 'user' | 'agent') {
  return { turnId: `turn-${id}`, startedAtMs: 1_000, completedAtMs: 2_000,
    item: role === 'user' ? { id, type: 'userMessage', content: [{ type: 'text', text }] }
      : { id, type: 'agentMessage', text } };
}

async function fixture(items: readonly unknown[] | null) {
  const root = await mkdtemp(join(tmpdir(), 'happier-codex-native-history-'));
  roots.push(root);
  const codexHome = join(root, 'home');
  await mkdir(codexHome);
  const nativeItemsPath = join(root, 'items.json');
  const requestsPath = join(root, 'requests.jsonl');
  await writeFile(nativeItemsPath, JSON.stringify(items ?? []));
  const server = await writeFakeCodexAppServerThreadListScript({ dir: root,
    ...(items === null ? {} : { nativeItemsPath }), requestsPath,
    nonArchivedThreads: [{ id: 'thread-native', name: 'A title is not history', updatedAt: 2 }],
  });
  return { root, codexHome, nativeItemsPath, requestsPath, params: {
    source: { kind: 'codexHome' as const, home: 'user' as const },
    activeServerDir: join(root, 'server'),
    env: createCodexAppServerProcessEnv(server, { CODEX_HOME: codexHome }),
    remoteSessionId: 'thread-native', maxItems: 2, maxBytes: 64 * 1024,
  } };
}

function paginatedLine(ordinal: number, type: string, payload: Record<string, unknown>): string {
  return JSON.stringify({ timestamp: new Date(Date.UTC(2026, 9, 5, 0, 55, 20 + ordinal)).toISOString(), ordinal, type, payload });
}

function paginatedMessage(ordinal: number, role: 'user' | 'assistant', content: readonly Record<string, unknown>[]): string {
  return paginatedLine(ordinal, 'response_item', { type: 'message', role, content });
}

async function writeRollout(codexHome: string, lines: readonly string[]): Promise<string> {
  const sessions = join(codexHome, 'sessions');
  await mkdir(sessions, { recursive: true });
  const path = join(sessions, 'rollout-2026-10-05T01-54-18-thread-native.jsonl');
  await writeFile(path, lines.join('\n') + '\n');
  return path;
}

describe('Codex native paginated direct history (0.162.1 contract)', () => {
  it('preserves native user client ids across pages without conflating repeated prompt text', async () => {
    const first = message('u1', 'repeat this prompt', 'user');
    const second = message('u2', 'repeat this prompt', 'user');
    const missing = message('u3', 'repeat this prompt', 'user');
    const nullable = message('u4', 'repeat this prompt', 'user');
    const f = await fixture([
      { ...first, item: { ...first.item, clientId: 'outbound-first' } },
      { ...second, item: { ...second.item, client_id: 'outbound-second' } },
      missing,
      { ...nullable, item: { ...nullable.item, clientId: null } },
    ]);
    const items = await loadDirectSessionTranscriptItems({ readPage: cursor => pageCodexTranscript({
      ...f.params, direction: 'older', cursor,
    }) });
    const nativeIds = ['u1', 'u2', 'u3', 'u4'].map(id =>
      `codex:native:thread-native:${JSON.stringify([`turn-${id}`, id])}:0`);
    expect(items.map(item => item.id)).toEqual(nativeIds);
    expect(items.map(item => item.localId)).toEqual([
      'outbound-first', 'outbound-second', nativeIds[2], nativeIds[3],
    ]);
    expect(items.map(item => item.raw)).toEqual(Array.from({ length: 4 }, () => ({
      role: 'user', content: { type: 'text', text: 'repeat this prompt' },
    })));
  });

  it('recovers original imported message dates from the configured native index when lifecycle times are null', async () => {
    const entries = [message('u1', 'original question', 'user'), message('a1', 'original answer', 'agent')]
      .map(entry => ({ ...entry, startedAtMs: null, completedAtMs: null }));
    const f = await fixture(entries);
    const sqliteHome = join(f.root, 'sqlite');
    await mkdir(sqliteHome);
    f.params.env.CODEX_SQLITE_HOME = f.codexHome;
    await writeFile(join(f.codexHome, 'config.toml'), `sqlite_home = ${JSON.stringify(sqliteHome)}\n`);
    const database = openSqliteDatabaseSync(join(sqliteHome, 'thread_history_1.sqlite'));
    database.exec('CREATE TABLE thread_items (thread_id TEXT, turn_id TEXT, item_id TEXT, created_at_ms INTEGER, PRIMARY KEY(thread_id, turn_id, item_id))');
    const dates = [1782474730890, 1782474745123];
    try {
      entries.forEach((entry, index) => database.prepare('INSERT INTO thread_items VALUES (?, ?, ?, ?)')
        .run('thread-native', entry.turnId, entry.item.id, dates[index]));
    } finally { database.close(); }
    const before = await readFile(join(sqliteHome, 'thread_history_1.sqlite'));
    const items = await loadDirectSessionTranscriptItems({ readPage: cursor => pageCodexTranscript({
      ...f.params, maxItems: 1, direction: 'older', cursor,
    }) });
    expect(items.map(item => item.createdAtMs)).toEqual(dates);
    expect(await readFile(join(sqliteHome, 'thread_history_1.sqlite'))).toEqual(before);
    const page = await pageCodexTranscript({ ...f.params, direction: 'older' });
    expect((await readAfterCodexTranscript({ ...f.params, cursor: page.tailCursor! })).items).toEqual([]);
    expect(items.map(item => item.id)).toEqual(page.items.map(item => item.id));
  });

  it('imports across pages when dates are indexed under the physical continuation UUID', async () => {
    const thread = '01900000-1111-7222-8333-000000000001';
    const segment = '01900000-1111-7222-8333-000000000abc';
    const entries = ['u1', 'u2'].map(id => ({ ...message(id, id, 'user'), startedAtMs: null, completedAtMs: null }));
    const f = await fixture(entries);
    f.params.remoteSessionId = thread;
    const db = openSqliteDatabaseSync(join(f.codexHome, 'thread_history_1.sqlite'));
    try {
      db.exec('CREATE TABLE thread_items (thread_id TEXT, turn_id TEXT, item_id TEXT, created_at_ms INTEGER, rollout_ordinal INTEGER)');
      entries.forEach((entry, i) => db.prepare('INSERT INTO thread_items VALUES (?, ?, ?, ?, ?)')
        .run(segment, entry.turnId, entry.item.id, Date.UTC(2026, 9, 5, 0, 55, 21 + i), 3 + i));
    } finally { db.close(); }
    const sessions = join(f.codexHome, 'sessions');
    await mkdir(sessions);
    await writeFile(join(sessions, `rollout-2026-10-05T01-54-18-${thread}_${segment.toUpperCase()}.jsonl`),
      paginatedLine(2, 'session_meta', { id: thread, history_mode: 'paginated',
        history_base: { thread_id: thread, end_byte_offset: 200, end_ordinal_exclusive: 2 } }) + '\n');
    const items = await loadDirectSessionTranscriptItems({ readPage: cursor => pageCodexTranscript({
      ...f.params, maxItems: 1, direction: 'older', cursor,
    }) });
    expect(items.map(item => item.createdAtMs)).toEqual([Date.UTC(2026, 9, 5, 0, 55, 21), Date.UTC(2026, 9, 5, 0, 55, 22)]);
  });

  it.each([
    { kind: 'plain direct', compressed: false, earlierAncestor: false },
    { kind: 'compressed direct', compressed: true, earlierAncestor: false },
    { kind: 'earlier fork ancestor', compressed: false, earlierAncestor: true },
  ])('uses dates only within the inherited prefix of a $kind segment', async ({ compressed, earlierAncestor }) => {
    const child = '01900000-1111-7222-8333-000000000003';
    const parent = '01900000-1111-7222-8333-000000000004';
    const parentSegment = '01900000-1111-7222-8333-000000000005';
    const ancestor = '01900000-1111-7222-8333-000000000006';
    const baseOwner = earlierAncestor ? ancestor : parent;
    const entry = { ...message('u1', 'question', 'user'), startedAtMs: null, completedAtMs: null };
    const f = await fixture([entry]);
    const sessions = join(f.codexHome, 'sessions');
    await mkdir(sessions);
    const rollout = (id: string) => join(sessions, `rollout-2026-10-05T01-54-18-${id}.jsonl`);
    const basePath = rollout(`${baseOwner}_${parentSegment}`);
    const base = Buffer.from(paginatedLine(0, 'session_meta', { id: baseOwner, history_mode: 'paginated' }) + '\n');
    const historyBase = (end: number) => ({
      thread_id: parentSegment, end_byte_offset: base.length, end_ordinal_exclusive: end,
    });
    const writeChild = (end: number) => writeFile(rollout(child), paginatedLine(end, 'session_meta', {
      id: child, history_mode: 'paginated', forked_from_id: parent, history_base: historyBase(end),
    }) + '\n');
    await writeFile(compressed ? `${basePath}.zst` : basePath, compressed ? zstdCompressSync(base) : base);
    if (earlierAncestor) {
      await writeFile(rollout(parent), paginatedLine(12, 'session_meta', {
        id: parent, history_mode: 'paginated', forked_from_id: ancestor, history_base: historyBase(12),
      }) + '\n');
    }
    const date = Date.UTC(2026, 9, 5);
    const db = openSqliteDatabaseSync(join(f.codexHome, 'thread_history_1.sqlite'));
    try {
      db.exec('CREATE TABLE thread_items (thread_id TEXT, turn_id TEXT, item_id TEXT, created_at_ms INTEGER, rollout_ordinal INTEGER)');
      db.prepare('INSERT INTO thread_items VALUES (?, ?, ?, ?, ?)').run(parentSegment, entry.turnId, entry.item.id, date, 10);
    } finally { db.close(); }
    const readPage = () => pageCodexTranscript({ ...f.params, remoteSessionId: child, direction: 'older' });
    await writeChild(10);
    expect((await readPage()).items.map(item => item.createdAtMs)).toEqual([0]);
    await writeChild(11);
    expect((await readPage()).items.map(item => item.createdAtMs)).toEqual([date]);
  });

  it('keeps readable content when the optional timestamp index is missing', async () => {
    const f = await fixture([{ ...message('u1', 'question', 'user'), startedAtMs: null, completedAtMs: null },
      message('a1', 'answer', 'agent')]);
    const page = await pageCodexTranscript({ ...f.params, direction: 'older' });
    expect(page.items).toMatchObject([
      { createdAtMs: 0, raw: { role: 'user', content: { text: 'question' } } },
      { createdAtMs: 1000, raw: { role: 'agent' } },
    ]);
    await expect(readFile(join(f.codexHome, 'thread_history_1.sqlite'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('does not require an index for filtered harness rows with no lifecycle times', async () => {
    const f = await fixture([{ ...message('hidden', '# AGENTS.md instructions', 'user'), startedAtMs: null, completedAtMs: null },
      message('a1', 'answer', 'agent')]);
    const page = await pageCodexTranscript({ ...f.params, direction: 'older' });
    expect(page.items.map(item => item.createdAtMs)).toEqual([1000]);
  });

  it('imports native reasoning as thinking between the user and answer, without exposing encrypted content', async () => {
    const f = await fixture([message('u1', 'question', 'user'),
      { turnId: 'turn-a1', startedAtMs: 1_000, completedAtMs: 2_000,
        item: { id: 'r1', type: 'reasoning', content: [], summary: ['Check the boundary', 'Then verify'], encrypted_content: 'opaque-private-reasoning' } },
      { turnId: 'turn-a1', startedAtMs: 1_000, completedAtMs: 2_000,
        item: { id: 'r2', type: 'reasoning', content: [], summary: [], encrypted_content: 'opaque-private-reasoning' } },
      message('a1', 'answer', 'agent')]);
    const items = await loadDirectSessionTranscriptItems({ readPage: cursor => pageCodexTranscript({
      ...f.params, maxItems: 1, direction: 'older', cursor,
    }) });
    expect(items.map(item => item.raw)).toMatchObject([
      { role: 'user', content: { type: 'text', text: 'question' } },
      { role: 'agent', content: { type: 'codex', data: { type: 'thinking', text: 'Check the boundary\n\nThen verify' } } },
      { role: 'agent', content: { type: 'codex', data: { type: 'message', message: 'answer' } } },
    ]);
    expect(JSON.stringify(items)).not.toContain('opaque-private-reasoning');
  });

  it('imports every native history page instead of importing the list preview, without resuming the thread', async () => {
    const f = await fixture([message('u1', 'question one', 'user'), message('a1', 'answer one', 'agent'),
      message('u2', 'question two', 'user'), message('a2', 'answer two', 'agent')]);
    const items = await loadDirectSessionTranscriptItems({ readPage: cursor => pageCodexTranscript({
      ...f.params, direction: 'older', cursor,
    }) });
    expect(items.map(item => item.raw.role)).toEqual(['user', 'agent', 'user', 'agent']);
    expect(JSON.stringify(items)).toContain('answer one');
    expect(JSON.stringify(items)).not.toContain('A title is not history');
    const methods = (await readFile(f.requestsPath, 'utf8')).trim().split('\n').map(line => JSON.parse(line).method);
    expect(methods).toContain('thread/items/list');
    expect(methods.filter(method => !['initialize', 'initialized', 'thread/items/list'].includes(method))).toEqual([]);
  });

  it('fails explicitly when neither rollout history nor a readable native history API is available', async () => {
    const f = await fixture(null);
    await expect(pageCodexTranscript({ ...f.params, direction: 'older' })).rejects.toBeInstanceOf(DirectSessionsProviderUnavailableError);
    await expect(readAfterCodexTranscript({ ...f.params, cursor: 'tail' })).rejects.toBeInstanceOf(DirectSessionsProviderUnavailableError);
  });

  it('follows native appends from the captured tail and preserves stable message identities', async () => {
    const initial = [message('u1', 'original', 'user'), message('a1', 'original answer', 'agent')];
    const f = await fixture(initial);
    const page = await pageCodexTranscript({ ...f.params, direction: 'older' });
    expect(page.tailCursor).toBeTruthy();
    const idle = await readAfterCodexTranscript({ ...f.params, cursor: page.tailCursor! });
    expect(idle.items).toEqual([]);
    await writeFile(f.nativeItemsPath, JSON.stringify([...initial, message('u2', 'new question', 'user'), message('a2', 'new answer', 'agent')]));
    const appended = await readAfterCodexTranscript({ ...f.params, cursor: idle.nextCursor! });
    const remainder = await readAfterCodexTranscript({ ...f.params, cursor: appended.nextCursor! });
    expect([...appended.items, ...remainder.items].map(item => item.raw.role)).toEqual(['user', 'agent']);
    const reread = await pageCodexTranscript({ ...f.params, direction: 'older' });
    expect([...appended.items, ...remainder.items].map(item => item.id)).toEqual(reread.items.map(item => item.id));
    expect((await readAfterCodexTranscript({ ...f.params, cursor: remainder.nextCursor! })).items).toEqual([]);
  });

  it('retains both halves of a native tool item across a one-message page budget', async () => {
    const f = await fixture([{ turnId: 'turn-tool', startedAtMs: 1_000, completedAtMs: 2_000,
      item: { id: 'command-1', type: 'commandExecution', command: 'pwd', cwd: '/project',
        status: 'completed', aggregatedOutput: '/project', exitCode: 0 } }]);
    const items = await loadDirectSessionTranscriptItems({ readPage: cursor => pageCodexTranscript({
      ...f.params, maxItems: 1, direction: 'older', cursor,
    }) });
    expect(items).toHaveLength(2);
    expect(items.map(item => (item.raw.content as { data: { type: string } }).data.type)).toEqual(['tool-call', 'tool-call-result']);
    expect(new Set(items.map(item => item.id)).size).toBe(2);
    expect(items[1]?.raw).toMatchObject({ content: { data: { output: { stdout: '/project', exitCode: 0 } } } });
  });

  it('returns an oversized native record alone and continues without truncating its contents', async () => {
    const text = 'large-result'.repeat(1000);
    const f = await fixture([message('before', 'before', 'user'), message('large', text, 'agent'), message('after', 'after', 'agent')]);
    const pages: number[] = [];
    const items = await loadDirectSessionTranscriptItems({ readPage: async cursor => {
      const page = await pageCodexTranscript({ ...f.params, maxBytes: 1024, direction: 'older', cursor });
      pages.push(page.items.length);
      return page;
    } });
    expect(items).toHaveLength(3);
    expect(new Set(items.map(item => item.id)).size).toBe(3);
    expect(items[1]?.raw.content).toMatchObject({ data: { message: text } });
    expect(pages).toEqual([1, 1, 1]);
  });

  it('imports native web searches, image views, and sleeps as tool rows', async () => {
    const results = [{ type: 'text_result', ref_id: 'turn0search0', title: 'Fusion benchmark', url: 'https://example.invalid/bench',
      domain: 'example.invalid', snippet: 'Fused kernels compared.' }];
    const tool = (item: Record<string, unknown>) => ({ turnId: 'turn-a1', startedAtMs: 1_000, completedAtMs: 2_000, item });
    const f = await fixture([message('u1', 'compare fused kernels', 'user'),
      tool({ id: 'search-1', type: 'webSearch', query: 'fused kernels', action: { type: 'search', query: 'fused kernels', queries: null }, results }),
      tool({ id: 'view-1', type: 'imageView', path: '/project/plot.png' }),
      tool({ id: 'sleep-1', type: 'sleep', durationMs: 30_000 }),
      message('a1', 'answer', 'agent')]);
    const items = await loadDirectSessionTranscriptItems({ readPage: cursor => pageCodexTranscript({
      ...f.params, direction: 'older', cursor,
    }) });
    expect(items.map(item => item.raw.content)).toMatchObject([
      { type: 'text', text: 'compare fused kernels' },
      { data: { type: 'tool-call', name: 'WebSearch', input: { query: 'fused kernels' } } },
      { data: { type: 'tool-call-result', output: { results } } },
      { data: { type: 'tool-call', name: 'view_image', input: { path: '/project/plot.png' } } },
      { data: { type: 'tool-call-result' } },
      { data: { type: 'tool-call', name: 'sleep', input: { durationMs: 30_000 } } },
      { data: { type: 'tool-call-result' } },
      { data: { type: 'message', message: 'answer' } },
    ]);
  });

  it('preserves native mixed user content instead of dropping image and skill parts', async () => {
    const content = [{ type: 'text', text: 'question with image' },
      { type: 'image', url: 'data:image/png;base64,aGVsbG8=', detail: 'original' },
      { type: 'skill', name: 'review', path: '/skills/review/SKILL.md' }];
    const f = await fixture([{ ...message('mixed', 'question with image', 'user'), item: { id: 'mixed', type: 'userMessage',
      clientId: 'mixed-client', content } }]);
    const items = await loadDirectSessionTranscriptItems({ readPage: cursor => pageCodexTranscript({
      ...f.params, direction: 'older', cursor,
    }) });
    expect(items).toHaveLength(1);
    expect(items[0]?.localId).toBe('mixed-client');
    expect(items[0]?.raw).toMatchObject({ role: 'user', meta: { codexNativeContent: content } });
    expect(items[0]?.raw.content).toMatchObject({ text: expect.stringContaining('question with image') });
    expect(JSON.stringify(items[0]?.raw.content)).not.toContain('aGVsbG8=');
  });

  it('persists complete encrypted native imports and writes nothing when later content is unsupported', async () => {
    const content = [{ type: 'text', text: 'Inspect this' }, { type: 'audio', fileId: 'native-audio' }];
    const answer = 'large native answer'.repeat(32_000);
    const nativeItems = [
      { ...message('mixed', '', 'user'), item: { id: 'mixed', type: 'userMessage', clientId: 'native-client', content } },
      { turnId: 'turn', startedAtMs: 1_000, completedAtMs: 2_000,
        item: { id: 'activity', type: 'subAgentActivity', kind: 'started', agentThreadId: 'child' } },
      message('answer', answer, 'agent'),
    ];
    const f = await fixture(nativeItems);
    const credentials = { token: 'import-test-token', encryption: { type: 'legacy' as const, secret: new Uint8Array(32).fill(7) } };
    const rawSession = V2SessionRecordSchema.parse({ id: 'import-target', seq: 0, createdAt: 1, updatedAt: 1,
      active: false, activeAt: 0, encryptionMode: 'e2ee', metadata: '', metadataVersion: 0,
      agentState: null, agentStateVersion: 0, dataEncryptionKey: null });
    const linked = { rawSession, metadata: {}, sessionPath: f.root, providerId: 'codex' as const,
      machineId: 'fixture-machine', remoteSessionId: 'thread-native', source: f.params.source, codexBackendMode: 'appServer' as const };
    // Boundaries: the existing fake native process and the server HTTP transport.
    // Catalog selection, paging, media adoption, encryption and import remain real.
    const post = vi.spyOn(axios, 'post').mockResolvedValue({ status: 200,
      data: { didWrite: true, message: { id: 'stored', seq: 1, localId: 'stored-local', createdAt: 1 } } });
    for (const [key, value] of Object.entries(f.params.env)) {
      if (value !== process.env[key]) vi.stubEnv(key, value);
    }
    vi.stubEnv('HAPPIER_DIRECT_SESSIONS_PAGE_MAX_ITEMS', '1');
    vi.stubEnv('HAPPIER_DIRECT_SESSIONS_PAGE_MAX_BYTES', '1024');
    try {
      await expect(importDirectSessionTranscript({ linked, credentials, sessionId: rawSession.id })).resolves.toEqual({ importedCount: 4 });
      const ctx = resolveSessionEncryptionContextFromCredentials(credentials, rawSession);
      const stored = post.mock.calls.map(call => {
        const body: unknown = call[1];
        if (!body || typeof body !== 'object' || !('content' in body)) throw new Error('Missing stored content');
        const envelope = SessionStoredMessageContentSchema.parse(body.content);
        if (envelope.t !== 'encrypted') throw new Error('Expected encrypted import');
        return decryptStoredSessionPayload({ mode: 'e2ee', ctx, value: envelope.c });
      });
      expect(stored).toMatchObject([
        { role: 'user', meta: { codexNativeContent: content } },
        { role: 'agent', content: { data: { type: 'tool-call', name: 'subAgentActivity' } } },
        { role: 'agent', content: { data: { type: 'tool-call-result' } } },
        { role: 'agent', content: { data: { type: 'message', message: answer } } },
      ]);
      expect(JSON.stringify(post.mock.calls)).not.toContain('native-audio');
      post.mockClear();
      await writeFile(f.nativeItemsPath, JSON.stringify([{ ...message('unsupported', '', 'user'), item: {
        id: 'unsupported', type: 'userMessage', content: [{ type: 'futureInput', privateBody: 'not disclosed' }],
      } }, ...nativeItems]));
      await expect(importDirectSessionTranscript({ linked, credentials, sessionId: rawSession.id })).rejects.toThrow('user content');
      expect(post).not.toHaveBeenCalled();
    } finally { post.mockRestore(); vi.unstubAllEnvs(); }
  });

  it('imports collaboration and dynamic tool records across partial pages without losing results', async () => {
    const native = [
      { id: 'activity', type: 'subAgentActivity', kind: 'interacted', agentThreadId: 'child', agentPath: '/root/child', completedAtMs: 20 },
      { id: 'collab', type: 'collabAgentToolCall', tool: 'spawnAgent', senderThreadId: 'parent', receiverThreadIds: ['child'], prompt: 'inspect', status: 'completed', agentsStates: { child: { status: 'running' } } },
      { id: 'dynamic', type: 'dynamicToolCall', namespace: 'catalog', tool: 'lookup', arguments: { query: 'fixture' }, success: true, contentItems: [{ type: 'inputText', text: 'result' }] },
    ];
    const f = await fixture(native.map(item => ({ turnId: 'turn', startedAtMs: 10, completedAtMs: 20, item })));
    const items = await loadDirectSessionTranscriptItems({ readPage: cursor => pageCodexTranscript({ ...f.params, maxItems: 1, direction: 'older', cursor }) });
    expect(items).toHaveLength(6);
    expect(new Set(items.map(item => item.id)).size).toBe(6);
    expect(items.map(item => item.raw.content)).toMatchObject([
      { data: { type: 'tool-call', name: 'subAgentActivity', input: { agentThreadId: 'child', kind: 'interacted' } } },
      { data: { type: 'tool-call-result', output: { completedAtMs: 20 } } },
      { data: { type: 'tool-call', name: 'spawnAgent', input: { prompt: 'inspect' } } },
      { data: { type: 'tool-call-result', output: { agentsStates: { child: { status: 'running' } } } } },
      { data: { type: 'tool-call', name: 'lookup', input: { namespace: 'catalog', arguments: { query: 'fixture' } } } },
      { data: { type: 'tool-call-result', output: { success: true, contentItems: [{ type: 'inputText', text: 'result' }] } } },
    ]);
  });

  it('distinguishes confirmed empty native history from unavailable history', async () => {
    const f = await fixture([]);
    const page = await pageCodexTranscript({ ...f.params, direction: 'older' });
    expect(page).toMatchObject({ items: [], hasMore: false, nextCursor: null });
    expect(page.tailCursor).toBeTruthy();
    await writeFile(f.nativeItemsPath, JSON.stringify([message('first', 'first later message', 'user')]));
    expect((await readAfterCodexTranscript({ ...f.params, cursor: page.tailCursor! })).items).toHaveLength(1);
  });

  it('uses native history for a paginated rollout instead of declaring its local segment complete', async () => {
    const f = await fixture([message('ancestor', 'inherited question', 'user'), message('local', 'local answer', 'agent')]);
    const sessions = join(f.codexHome, 'sessions');
    await mkdir(sessions);
    await writeFile(join(sessions, 'rollout-2026-01-02T00-00-00-thread-native.jsonl'),
      JSON.stringify({ type: 'session_meta', payload: { id: 'thread-native', history_mode: 'paginated',
        history_base: { thread_id: 'ancestor-thread', end_byte_offset: 100, end_ordinal_exclusive: 2 } } }) + '\n');
    const page = await pageCodexTranscript({ ...f.params, direction: 'older' });
    expect(page.items).toHaveLength(2);
    expect(JSON.stringify(page.items)).toContain('inherited question');
    await writeFile(f.nativeItemsPath, '[]');
    await expect(pageCodexTranscript({ ...f.params, direction: 'older' })).rejects.toBeInstanceOf(DirectSessionsProviderUnavailableError);
  });

  it.each(['plain', 'compressed'] as const)('imports a copied, self-contained %s paginated rollout with mixed and image-only messages', async (format) => {
    // Shape of a Codex Desktop 0.159.2 rollout copied from Windows: Codex's state row still names the
    // Windows rollout path, so thread/items/list fails, but the local file holds the whole history.
    const f = await fixture(null);
    const imageUrl = 'data:image/png;base64,aGVsbG8=';
    const path = await writeRollout(f.codexHome, [
      paginatedLine(0, 'session_meta', { id: 'thread-native', cwd: 'C:\\Secure Documents\\Project', originator: 'Codex Desktop',
        cli_version: '0.159.2', source: 'vscode', history_mode: 'paginated' }),
      paginatedLine(1, 'world_state', { cwd: 'C:\\Secure Documents\\Project' }),
      paginatedMessage(2, 'user', [{ type: 'input_text', text: 'imported question' },
        { type: 'input_image', image_url: imageUrl, detail: 'original' }]),
      paginatedLine(3, 'token_usage_record', { total_tokens: 10 }),
      paginatedMessage(4, 'assistant', [{ type: 'output_text', text: 'imported answer' }]),
      paginatedMessage(5, 'user', [{ type: 'input_image', file_id: 'native-image' }]),
    ]);
    if (format === 'compressed') {
      await writeFile(`${path}.zst`, zstdCompressSync(await readFile(path)));
      await rm(path);
    }
    const items = await loadDirectSessionTranscriptItems({ readPage: cursor => pageCodexTranscript({
      ...f.params, maxItems: 1, direction: 'older', cursor,
    }) });
    expect(items.map(item => item.raw)).toMatchObject([
      { role: 'user', content: { type: 'text', text: expect.stringContaining('imported question') },
        meta: { codexNativeContent: [{ type: 'text', text: 'imported question' }, { type: 'image', url: imageUrl, detail: 'original' }] } },
      { content: { data: { type: 'message', message: 'imported answer' } } },
      { role: 'user', content: { type: 'text', text: expect.any(String) },
        meta: { codexNativeContent: [{ type: 'image', fileId: 'native-image' }] } },
    ]);
    expect(items.map(item => item.createdAtMs)).toEqual([
      Date.parse('2026-10-05T00:55:22Z'), Date.parse('2026-10-05T00:55:24Z'), Date.parse('2026-10-05T00:55:25Z'),
    ]);
    expect(JSON.stringify(items.map(item => item.raw.content))).not.toContain('aGVsbG8=');
    const follow = await readAfterCodexTranscript({ ...f.params, cursor: 'tail' });
    expect(follow.items).toEqual([]);
  });

  it('continues paging and following the rollout after native history recovers', async () => {
    const f = await fixture([]);
    const path = await writeRollout(f.codexHome, [
      paginatedLine(0, 'session_meta', { id: 'thread-native', history_mode: 'paginated' }),
      paginatedMessage(1, 'user', [{ type: 'input_text', text: 'old imported question' }]),
      paginatedMessage(2, 'assistant', [{ type: 'output_text', text: 'recent imported answer' }]),
    ]);
    const params = { ...f.params, maxItems: 1, direction: 'older' as const };
    const first = await pageCodexTranscript(params);
    expect(first.items.map(item => item.raw)).toMatchObject([
      { content: { data: { type: 'message', message: 'recent imported answer' } } },
    ]);
    expect(first.nextCursor).toBeTruthy();
    expect(first.tailCursor).toBeTruthy();

    await writeFile(f.nativeItemsPath, JSON.stringify([message('native', 'recovered native history', 'user')]));
    expect((await pageCodexTranscript(params)).items.map(item => item.raw)).toMatchObject([
      { content: { text: 'recovered native history' } },
    ]);
    const second = await pageCodexTranscript({ ...params, cursor: first.nextCursor! });
    expect(second.items.map(item => item.raw)).toMatchObject([{ content: { text: 'old imported question' } }]);
    expect(second.truncationReason).toBeUndefined();

    await appendFile(path, paginatedMessage(3, 'user', [{ type: 'input_text', text: 'appended to imported rollout' }]) + '\n');
    const followed = await readAfterCodexTranscript({ ...f.params, cursor: first.tailCursor! });
    expect(followed.items.map(item => item.raw)).toMatchObject([{ content: { text: 'appended to imported rollout' } }]);
    expect(followed.truncationReason).toBeUndefined();
    expect((await readAfterCodexTranscript({ ...f.params, cursor: followed.nextCursor! })).items).toEqual([]);

    await rm(path);
    expect(await pageCodexTranscript({ ...params, cursor: first.nextCursor! })).toMatchObject({
      items: [], truncated: true, truncationReason: 'source_discontinuity',
    });
  });

  it.each([
    ['unreadable', '{"type":"session_meta","payload":'],
    ['missing', null],
    ['mismatched', paginatedLine(0, 'session_meta', { id: 'another-thread', history_mode: 'paginated' })],
  ])('does not import a rollout with %s lineage metadata', async (_label, header) => {
    const f = await fixture(null);
    await writeRollout(f.codexHome, [
      ...(header ? [header] : []),
      paginatedMessage(1, 'assistant', [{ type: 'output_text', text: 'unverified local segment' }]),
    ]);
    await expect(pageCodexTranscript({ ...f.params, direction: 'older' })).rejects.toBeInstanceOf(DirectSessionsProviderUnavailableError);
  });

  it('keeps rejecting an unreadable paginated segment that inherits history', async () => {
    const f = await fixture(null);
    const sessions = join(f.codexHome, 'sessions');
    await mkdir(sessions);
    await writeFile(join(sessions, 'rollout-2026-01-02T00-00-00-thread-native.jsonl'), [
      JSON.stringify({ type: 'session_meta', payload: { id: 'thread-native', history_mode: 'paginated',
        history_base: { thread_id: 'ancestor-thread', end_byte_offset: 100, end_ordinal_exclusive: 2 } } }),
      JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'local tail only' }] } }),
    ].join('\n') + '\n');
    await expect(pageCodexTranscript({ ...f.params, direction: 'older' })).rejects.toBeInstanceOf(DirectSessionsProviderUnavailableError);
  });

  it('keeps a native cursor on its source when a legacy rollout appears later', async () => {
    const f = await fixture([message('original', 'native original', 'user')]);
    const page = await pageCodexTranscript({ ...f.params, direction: 'older' });
    const sessions = join(f.codexHome, 'sessions');
    await mkdir(sessions);
    await writeFile(join(sessions, 'rollout-2026-01-02T00-00-00-thread-native.jsonl'),
      JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'text', text: 'different rollout history' }] } }) + '\n');
    expect((await readAfterCodexTranscript({ ...f.params, cursor: page.tailCursor! })).items).toEqual([]);
  });
});
