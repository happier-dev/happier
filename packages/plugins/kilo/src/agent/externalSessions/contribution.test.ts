import { mkdir, mkdtemp, readFile, rm, writeFile, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentExternalSessionsContribution, AgentExternalSessionsInvocation } from '@happier-dev/plugin-sdk/sessions/external';
import { AgentExternalSessionTranscriptRawRecordSchema } from '@happier-dev/plugin-sdk/sessions/external';
import { openSqliteDatabaseSync } from '@happier-dev/plugin-sdk/fs';
import { AGENT_UNSUPPORTED_CONTENT_TEXT } from '@happier-dev/plugin-sdk/sessions/file-stores';
import type { ManagedServiceHandle } from '@happier-dev/plugin-sdk/managed-services';
import { KILO_PLUGIN } from '../../manifest.js';

const roots: string[] = [];
afterEach(async () => { vi.restoreAllMocks(); await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });

type Fixture = { session: { id: string; version: string; time: { created: number; updated: number }; revert?: { messageID: string; partID?: string } };
  messages: { id: string; sessionID: string; role: string; time: { created: number } }[];
  parts: { id: string; sessionID: string; messageID: string; type: string; text?: string }[] };
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'happier-kilo-reader-')); roots.push(root);
  const data: Fixture = JSON.parse(await readFile(new URL('./__fixtures__/kilo-json-1.0.25.json', import.meta.url), 'utf8'));
  const put = async (path: string, value: unknown) => { await mkdir(dirname(path), { recursive: true });
    await writeFile(path, JSON.stringify(value).replaceAll('東京', '\\u6771\\u4eac')); };
  const sessionPath = join(root, 'session', 'project', 'ses_fixture.json');
  await put(sessionPath, data.session);
  for (const message of data.messages) await put(join(root, 'message', message.sessionID, `${message.id}.json`), message);
  for (const part of data.parts) await put(join(root, 'part', part.messageID, `${part.id}.json`), part);
  return { root, data, put, sessionPath, ...await registeredReader(root) };
}

async function registeredReader(root: string) {
  const registered: AgentExternalSessionsContribution[] = [];
  // Real activate ABI; only the host registration boundary is captured.
  await KILO_PLUGIN.activate({
    agents: { register: () => {},
      registerExternalSessions: (_id: string, contribution: AgentExternalSessionsContribution) => registered.push(contribution),
      registerExternalSessionObservation: () => {},
    },
    providers: { registerUsageParser: () => {} },
    connectedAccounts: { register: () => {} },
  } as Parameters<typeof KILO_PLUGIN.activate>[0]);
  expect(registered, 'Kilo must register a consumed native transcript reader').toHaveLength(1);
  const invocation = { signal: new AbortController().signal, maxSerializedBytes: 1_048_576,
    managedEndpointRead: async () => { throw new Error('No vendor server reads'); },
    exec: { run: async () => { throw new Error('No vendor process launches'); } },
    ripgrep: { run: async () => { throw new Error('Decoded JSON parts are the search authority'); } },
  } as AgentExternalSessionsInvocation;
  return { reader: registered[0]!, request: { ...invocation, source: { kind: 'kiloStorage', storageRoot: root }, maxItems: 100 } };
}

describe('registered Kilo 7.8.40 SQLite history', () => {
  it.each([
    { localId: 'claude', format: 'claude', name: 'selected.jsonl', row: { type: 'user', message: { role: 'user', content: 'Synthetic import' } } },
    { localId: 'codex', format: 'codex', name: 'rollout-selected.jsonl', row: { type: 'session_meta', payload: { id: '98ce73fd-3bc1-44d8-8d35-f6735db88ffb' } } },
  ])('imports the exact $format input and reopens the vendor receipt through the registered reader', async (source) => {
    const root = await mkdtemp(join(tmpdir(), 'happier-kilo-import-'));
    roots.push(root);
    const checkout = join(root, 'checkout');
    await mkdir(checkout);
    const file = join(checkout, source.name);
    await writeFile(file, JSON.stringify(source.row) + '\n');
    const remoteSessionId = '98ce73fd-3bc1-44d8-8d35-f6735db88ffb';
    const databasePath = join(root, 'kilo.db');
    const { reader, request } = await registeredReader(root);
    let importedId = '';
    // Simulate only the vendor HTTP/process boundary. The import receives the
    // exact response and the real Kilo reader opens the database it produced.
    const handler = {
      async request(call: Parameters<ManagedServiceHandle['request']>[0]) {
        const url = new URL(call.pathAndQuery, 'http://fixture.invalid');
        const body = JSON.parse(new TextDecoder().decode(call.body as Uint8Array));
        expect(body).toMatchObject({ cwd: checkout, formats: [source.format] });
        let payload;
        if (url.pathname === '/kilocode/migrate/sessions/discover') {
          expect(writeAdmitted).toBe(false);
          payload = { sessions: [{ id: remoteSessionId, format: source.format, path: file }] };
        } else {
          expect(url.pathname).toBe('/kilocode/migrate/sessions');
          expect(writeAdmitted).toBe(true);
          expect(body.ids).toEqual([remoteSessionId]);
          const db = openSqliteDatabaseSync(databasePath);
          try {
            db.exec(await readFile(new URL('./__fixtures__/kilo-sqlite-7.8.40-initial.sql', import.meta.url), 'utf8'));
            importedId = String(db.prepare('SELECT id FROM session').get()?.id);
          } finally {
            db.close();
          }
          payload = { sessions: [{ id: remoteSessionId, format: source.format, sessionID: importedId, skipped: false }] };
        }
        const response = Response.json(payload);
        return { ok: response.ok, status: response.status, statusText: response.statusText,
          headers: Object.fromEntries(response.headers), body: response.body };
      },
      async waitUntilHealthy() {},
      async dispose() {},
    } as ManagedServiceHandle;

    let writeAdmitted = false;
    const imported = await reader.nativeImport?.importSession({
      async beforeWrite() { writeAdmitted = true; },
      signal: request.signal, checkout, targetSource: request.source, exec: request.exec,
      sourceAgent: { pluginId: `happier.agent.${source.localId}`, localId: source.localId },
      nativeSource: { path: file, remoteSessionId },
      managedServices: { async supervise(spec) {
        expect(spec.mode).toMatchObject({ kind: 'spawn', launch: { env: { KILO_DB: databasePath } } });
        return handler;
      } },
    });
    expect(imported, 'the Kilo native receipt must retain its database for Link').toMatchObject({
      ok: true,
      value: { remoteSessionId: importedId, source: { kind: 'kiloStorage', storageRoot: root, databasePath } },
    });
    expect(importedId).not.toBe(remoteSessionId);
    if (!imported?.ok) throw new Error('Expected the Kilo import receipt');
    const retained = { ...request, recordedNativeSource: true as const };
    const linked = await reader.resolveLinkedIdentity({ ...retained, ...imported.value });
    if (!linked.ok) throw new Error(`Could not reopen the imported session: ${linked.code}`);
    const page = await reader.pageTranscript({ ...retained, ...linked.value, direction: 'older' });
    expect(page).toMatchObject({ ok: true, value: { items: [
      { raw: { role: 'user' } }, { raw: { role: 'agent', content: { data: { message: 'Reader capture reply 1.' } } } },
    ] } });
    expect(await readFile(file, 'utf8')).toBe(JSON.stringify(source.row) + '\n');
  });

  it('follows SQLite through assistant finalization and a WAL append, and detects a text rewrite', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-kilo-sqlite-'));
    roots.push(root);
    const path = join(root, 'kilo.db');
    const db = openSqliteDatabaseSync(path);
    try {
      db.exec('PRAGMA journal_mode = WAL');
      db.exec(await readFile(new URL('./__fixtures__/kilo-sqlite-7.8.40-initial.sql', import.meta.url), 'utf8'));
      // Kilo 7.11.3 adds numeric metrics to the step-finish record.
      db.prepare(`UPDATE part SET data = json_set(data, '$.metrics', json(?))
        WHERE json_extract(data, '$.type') = 'step-finish'`).run(JSON.stringify({ total: 17 }));
      const assistantMessage = db.prepare(`SELECT id, data FROM message
        WHERE json_extract(data, '$.role') = 'assistant'`).get();
      if (typeof assistantMessage?.id !== 'string' || typeof assistantMessage.data !== 'string') {
        throw new Error('Expected the finalized assistant message in the fixture');
      }
      db.prepare(`UPDATE message SET data = json_remove(data, '$.time.completed', '$.finish', '$.cost', '$.tokens')
        WHERE id = ?`).run(assistantMessage.id);
      const { reader, request } = await registeredReader(root);
      const initial = await reader.listCandidates({ ...request, searchTarget: 'content', searchTerm: 'Reader capture question 1' });
      expect(initial).toMatchObject({ ok: true, value: { contentCoverage: 'complete',
        candidates: [{ remoteSessionId: expect.stringMatching(/^ses_/u), match: { snippet: expect.stringContaining('Reader capture question 1') } }] } });
      if (!initial.ok) throw new Error('Current Kilo session could not be found');
      const { remoteSessionId } = initial.value.candidates[0]!;
      const session = { ...request, remoteSessionId };
      expect(await reader.resolveSource(request)).toMatchObject({ ok: true, value: { accountingSource: {
        watchFileChanges: { files: [path, `${path}-wal`], topologyDirectories: [root] },
      } } });
      expect(await reader.resolveLinkIdentity(session)).toMatchObject({ ok: true, value: { remoteSessionId } });
      const page = await reader.pageTranscript({ ...session, direction: 'older' });
      expect(page).toMatchObject({ ok: true, value: { items: [
        { raw: { role: 'user', content: { text: '"Reader capture question 1."' } } },
        { raw: { role: 'agent', content: { data: { message: 'Reader capture reply 1.' } } } },
      ], hasMore: false } });
      if (!page.ok || !page.value.tailCursor) throw new Error('Current Kilo session had no tail cursor');
      expect(page.value.truncated).toBeFalsy();
      expect(page.value.diagnostics).toBeUndefined();
      db.prepare('UPDATE message SET data = ? WHERE id = ?').run(assistantMessage.data, assistantMessage.id);
      expect(await reader.readAfterTranscript({ ...session, cursor: page.value.tailCursor }))
        .toMatchObject({ ok: true, value: { outcome: 'already_current' } });
      db.exec(await readFile(new URL('./__fixtures__/kilo-sqlite-7.8.40-append.sql', import.meta.url), 'utf8'));
      const follow = await reader.readAfterTranscript({ ...session, cursor: page.value.tailCursor });
      expect(follow).toMatchObject({ ok: true, value: { outcome: 'advanced', items: [
        { raw: { role: 'user', content: { text: '"Reader capture question 2."' } } },
        { raw: { role: 'agent', content: { data: { message: 'Reader capture reply 2.' } } } },
      ], hasMore: false } });
      if (!follow.ok || follow.value.outcome !== 'advanced') throw new Error('Current Kilo session could not be followed');
      expect(await reader.readAfterTranscript({ ...session, cursor: follow.value.nextCursor }))
        .toMatchObject({ ok: true, value: { outcome: 'already_current' } });
      db.prepare('UPDATE part SET data = ? WHERE id = ?').run(
        JSON.stringify({ type: 'text', text: 'rewritten' }), page.value.items[0]!.id,
      );
      expect(await reader.readAfterTranscript({ ...session, cursor: follow.value.nextCursor }))
        .toMatchObject({ ok: true, value: { outcome: 'source_replaced' } });
      db.exec(`UPDATE part SET data = json_set(data, '$.type', 'future-part')
        WHERE json_type(data, '$.metrics') IS NOT NULL`);
      expect(await reader.pageTranscript({ ...session, direction: 'older' })).toMatchObject({ ok: true, value: {
        truncated: true,
        diagnostics: [{ code: 'unsupported_record', severity: 'required' }],
        items: expect.arrayContaining([
          { id: expect.any(String), localId: expect.any(String), createdAtMs: expect.any(Number), messageRole: 'agent',
            raw: { role: 'agent', content: { type: 'acp', agentId: 'kilo', data: { type: 'message', message: AGENT_UNSUPPORTED_CONTENT_TEXT } } } },
        ]),
      } });
    } finally { db.close(); }
  });
});

describe('registered Kilo JSON history', () => {
  it('reopens a tool permission refusal with the reason displayed by the live session', async () => {
    const f = await fixture();
    const part = f.data.parts.find(item => item.type === 'tool')!;
    const path = join(f.root, 'part', part.messageID, `${part.id}.json`);
    const original = JSON.parse(await readFile(path, 'utf8'));
    const reason = 'The user has specified a rule which prevents you from using this specific tool call.';
    await f.put(path, { ...original, state: {
      status: 'error',
      input: original.state.input,
      error: reason + ' Here are some of the relevant rules [{"permission":"bash","action":"deny","pattern":"*"}]',
    } });

    const page = await f.reader.pageTranscript({ ...f.request, remoteSessionId: part.sessionID, direction: 'older' });
    expect(page).toMatchObject({ ok: true, value: { items: expect.arrayContaining([
      expect.objectContaining({ raw: expect.objectContaining({ content: expect.objectContaining({
        data: expect.objectContaining({ type: 'tool-result', output: reason, isError: true }),
      }) }) }),
    ]) } });
  });

  it('observes the complete source, honors admission-only resolution, and binds continuations to the source and query', async () => {
    const f = await fixture();
    const resolved = await f.reader.resolveSource(f.request);
    expect(resolved).toMatchObject({ ok: true, value: { accountingSource: {
      rootPath: f.root, rootField: 'storageRoot', changeObservation: 'watch_file_changes',
      watchFileChanges: { topologyDirectories: [f.root], files: expect.arrayContaining([
        f.sessionPath, join(f.root, 'message', 'ses_fixture', 'msg_02.json'), join(f.root, 'part', 'msg_02', 'prt_03.json'),
      ]) },
    } } });
    expect(await f.reader.resolveSource({ ...f.request, includeAccountingSource: false })).toEqual({ ok: true, value: { source: f.request.source } });
    const identity = await f.reader.resolveLinkIdentity({ ...f.request, remoteSessionId: 'ses_fixture' });
    expect(identity).toMatchObject({ ok: true, value: { source: f.request.source, remoteSessionId: 'ses_fixture' } });
    const page = await f.reader.pageTranscript({ ...f.request, maxItems: 1, remoteSessionId: 'ses_fixture', direction: 'older' });
    expect(page.ok).toBe(true); if (!page.ok) return;
    const otherRoot = await mkdtemp(join(tmpdir(), 'happier-kilo-other-')); roots.push(otherRoot);
    expect(await f.reader.readAfterTranscript({ ...f.request, source: { kind: 'kiloStorage', storageRoot: otherRoot },
      remoteSessionId: 'ses_fixture', cursor: page.value.tailCursor! })).not.toMatchObject({ ok: true, value: { outcome: 'advanced' } });
    const bounded = await f.reader.pageTranscript({ ...f.request, maxSerializedBytes: 750, remoteSessionId: 'ses_fixture', direction: 'older' });
    expect(bounded.ok).toBe(true);
    expect(Buffer.byteLength(JSON.stringify(bounded))).toBeLessThanOrEqual(750);
  });

  it('finds body-only escaped, non-ASCII and long text with exact ordered transcript locators, excluding tool metadata', async () => {
    const f = await fixture();
    const long = 'x'.repeat(12_000) + ' distantbody';
    await f.put(join(f.root, 'part', 'msg_02', 'prt_05.json'), { id: 'prt_05', sessionID: 'ses_fixture', messageID: 'msg_02', type: 'text', text: long });
    const page = await f.reader.pageTranscript({ ...f.request, remoteSessionId: 'ses_fixture', direction: 'older' });
    expect(page.ok).toBe(true); if (!page.ok) return;
    expect(page.value.items.every(item => AgentExternalSessionTranscriptRawRecordSchema.safeParse(item.raw).success)).toBe(true);
    expect(page.value.items.map(item => item.id)).toEqual(['prt_01', 'prt_02', 'prt_03', 'prt_04:call', 'prt_04', 'prt_05']);
    for (const searchTerm of ['body-only phrase', '"quotes"\n東京', '東京 café', 'distantbody', 'visible tool result']) {
      const hits = await f.reader.listCandidates({ ...f.request, searchTarget: 'content', searchTerm });
      expect(hits).toMatchObject({ ok: true, value: { candidates: [{ remoteSessionId: 'ses_fixture', match: {
        snippet: expect.stringContaining(searchTerm), sourceItemId: expect.any(String) } }], contentCoverage: 'complete' } });
      if (hits.ok) expect(page.value.items[hits.value.candidates[0]!.match!.messageIndex]!.id).toBe(hits.value.candidates[0]!.match!.sourceItemId);
    }
    expect(await f.reader.listCandidates({ ...f.request, searchTarget: 'content', searchTerm: 'metadata-only phrase' }))
      .toMatchObject({ ok: true, value: { candidates: [], contentCoverage: 'complete' } });
  });

  it('pages backward and detects same-message edits and revert before read-after can append abandoned text', async () => {
    const f = await fixture();
    const page = await f.reader.pageTranscript({ ...f.request, maxItems: 3, remoteSessionId: 'ses_fixture', direction: 'older' });
    expect(page.ok).toBe(true); if (!page.ok) return;
    expect(page.value.items.map(i => i.id)).toEqual(['prt_03', 'prt_04:call', 'prt_04']);
    const older = await f.reader.pageTranscript({ ...f.request, maxItems: 3, remoteSessionId: 'ses_fixture', direction: 'older', cursor: page.value.nextCursor! });
    expect(older.ok && older.value.items.map(i => i.id)).toEqual(['prt_01', 'prt_02']);
    await f.put(join(f.root, 'part', 'msg_02', 'prt_05.json'), { id: 'prt_05', sessionID: 'ses_fixture', messageID: 'msg_02', type: 'text', text: 'garnet appended message' });
    const appended = await f.reader.readAfterTranscript({ ...f.request, remoteSessionId: 'ses_fixture', cursor: page.value.tailCursor! });
    expect(appended).toMatchObject({ ok: true, value: { outcome: 'advanced', items: [{ id: 'prt_05' }] } });
    await f.put(join(f.root, 'part', 'msg_02', 'prt_03.json'), { ...f.data.parts[1], text: 'rewritten settled body' });
    expect(await f.reader.readAfterTranscript({ ...f.request, remoteSessionId: 'ses_fixture', cursor: page.value.tailCursor! }))
      .toMatchObject({ ok: true, value: { outcome: 'source_replaced' } });
    await f.put(f.sessionPath, { ...f.data.session, revert: { messageID: 'msg_02', partID: 'prt_03' } });
    const reverted = await f.reader.pageTranscript({ ...f.request, remoteSessionId: 'ses_fixture', direction: 'older' });
    expect(reverted.ok && reverted.value.items.map(i => i.id)).toEqual(['prt_01']);
    expect(await f.reader.listCandidates({ ...f.request, searchTarget: 'content', searchTerm: 'garnet' }))
      .toMatchObject({ ok: true, value: { candidates: [], contentCoverage: 'complete' } });
  });

  it('yields partial search pages under caller deadlines and continues without losing a body hit', async () => {
    const f = await fixture();
    const request = { ...f.request, searchTarget: 'content' as const, searchTerm: 'body-only' };
    const page = await f.reader.listCandidates({ ...request, scanDeadlineAtMs: Date.now() });
    expect(page).toMatchObject({ ok: true, value: { contentCoverage: 'partial', candidates: [], nextCursor: expect.any(String) } });
    if (!page.ok || !page.value.nextCursor) throw new Error('Search did not return a continuation at its deadline');
    const cursor = page.value.nextCursor;
    expect(await f.reader.listCandidates({ ...request, searchTerm: 'different query', cursor }))
      .toMatchObject({ ok: false, code: 'source_invalid' });
    expect(await f.reader.listCandidates({ ...request, cursor }))
      .toMatchObject({ ok: true, value: { contentCoverage: 'complete', nextCursor: null,
        candidates: [{ remoteSessionId: 'ses_fixture', match: { snippet: expect.stringContaining('body-only') } }] } });
  });

  it.each(['directly', 'after resuming'])('finds an older readable item across a missing message %s', async mode => {
    const f = await fixture();
    await rm(join(f.root, 'part', 'msg_02'), { recursive: true });
    const request = { ...f.request, searchTarget: 'content' as const, searchTerm: 'quartz' };
    let cursor: string | undefined;
    if (mode === 'after resuming') {
      const first = await f.reader.listCandidates({ ...request, scanDeadlineAtMs: Date.now() });
      expect(first).toMatchObject({ ok: true, value: { contentCoverage: 'partial', candidates: [], nextCursor: expect.any(String) } });
      if (!first.ok || !first.value.nextCursor) throw new Error('Expected a search continuation');
      cursor = first.value.nextCursor;
    }
    expect(await f.reader.listCandidates({ ...request, cursor })).toMatchObject({
      ok: true, value: { contentCoverage: 'partial', searchIncomplete: true, nextCursor: null,
        candidates: [{ remoteSessionId: 'ses_fixture', match: {
          sourceItemId: 'prt_01', messageIndex: 0, snippet: expect.stringContaining('quartz'),
        } }],
      },
    });
  });

  it('preserves partial coverage on a native miss when an active message has no parts', async () => {
    const f = await fixture();
    const request = { ...f.request, searchTarget: 'content' as const, searchTerm: 'absent phrase',
      ripgrep: { run: async () => ({ exitCode: 1, stdout: '', stderr: '' }) },
    };
    expect(await f.reader.listCandidates(request)).toMatchObject({ ok: true, value: { candidates: [], contentCoverage: 'complete' } });
    await rm(join(f.root, 'part', 'msg_02'), { recursive: true });
    expect(await f.reader.listCandidates(request)).toMatchObject({ ok: true, value: { candidates: [], contentCoverage: 'partial' } });
  });

  it('reports unknown versions and missing parts as incomplete, and confines ids and symlinks', async () => {
    const f = await fixture();
    await f.put(f.sessionPath, { ...f.data.session, version: '99.0.0' });
    expect(await f.reader.listCandidates({ ...f.request, searchTarget: 'content', searchTerm: 'quartz' }))
      .toMatchObject({ ok: true, value: { candidates: [], contentCoverage: 'partial' } });
    const unknown = await f.reader.pageTranscript({ ...f.request, remoteSessionId: 'ses_fixture', direction: 'older' });
    expect(unknown.ok && unknown.value.truncated).toBe(true);
    await f.put(f.sessionPath, f.data.session);
    await rm(join(f.root, 'part', 'msg_02'), { recursive: true });
    expect(await f.reader.listCandidates({ ...f.request, searchTarget: 'content', searchTerm: 'missing' }))
      .toMatchObject({ ok: true, value: { contentCoverage: 'partial' } });
    expect(await f.reader.pageTranscript({ ...f.request, remoteSessionId: '../escape', direction: 'older' })).toMatchObject({ ok: false, code: 'invalid_request' });
    await symlink(tmpdir(), join(f.root, 'part', 'msg_02'), 'dir');
    expect(await f.reader.listCandidates({ ...f.request, searchTarget: 'content', searchTerm: 'missing' }))
      .toMatchObject({ ok: false, code: 'source_invalid' });
    const controller = new AbortController(); controller.abort();
    expect(await f.reader.listCandidates({ ...f.request, signal: controller.signal })).toMatchObject({ ok: false, code: 'cancelled' });
  });

  it('does not silently accept future content fields in the pinned dialect', async () => {
    const f = await fixture();
    const initial = await f.reader.pageTranscript({ ...f.request, remoteSessionId: 'ses_fixture', direction: 'older' });
    expect(initial.ok).toBe(true); if (!initial.ok) return;
    await f.put(join(f.root, 'part', 'msg_02', 'prt_03.json'), { ...f.data.parts[1], futureVisibility: 'hidden' });
    expect(await f.reader.listCandidates({ ...f.request, searchTarget: 'content', searchTerm: 'body-only' }))
      .toMatchObject({ ok: true, value: { candidates: [], contentCoverage: 'partial' } });
    expect(await f.reader.listCandidates({ ...f.request, searchTarget: 'content', searchTerm: 'visible tool result' }))
      .toMatchObject({ ok: true, value: { contentCoverage: 'partial', candidates: [{
        remoteSessionId: 'ses_fixture', match: { sourceItemId: 'prt_04', messageIndex: 4 },
      }] } });
    expect(await f.reader.readAfterTranscript({ ...f.request, remoteSessionId: 'ses_fixture', cursor: initial.value.tailCursor! }))
      .toMatchObject({ ok: true, value: { outcome: 'read_failed', diagnostics: [{ code: 'unsupported_record', severity: 'required' }] } });
  });
});
