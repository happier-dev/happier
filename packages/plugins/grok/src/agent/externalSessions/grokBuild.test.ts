import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { openSqliteDatabaseSync } from '@happier-dev/plugin-sdk/fs';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import type { AgentExternalSessionsInvocation } from '@happier-dev/plugin-sdk/sessions/external';
import { activate, PLUGIN_MANIFEST } from '../../manifest.js';
import native from './__fixtures__/grok-build-2.0.15.json';

it('browses and follows a unified Grok Build 2.0.15 session in the installed reader', async () => {
  const home = await mkdtemp(join(tmpdir(), 'happier-grok-build-'));
  const root = join(home, '.grok');
  const id = native.first.meta.sessionId;
  const dir = join(root, 'agent-host', 'sessions', id);
  const database = join(dir, 'session.sqlite');
  const metadata = join(dir, 'meta.json');
  vi.stubEnv('GROK_HOME', root);
  const kit = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: { activate } });
  try {
    await mkdir(dir, { recursive: true });
    const setState = async (fixture: { meta: typeof native.first.meta; rootHex: string; messages: Record<string, string> }) => {
      const db = openSqliteDatabaseSync(database);
      try {
        db.exec('PRAGMA journal_mode = WAL; CREATE TABLE IF NOT EXISTS cursorDiskKV (key TEXT UNIQUE ON CONFLICT REPLACE, value BLOB)');
        const upsert = db.prepare('INSERT INTO cursorDiskKV (key, value) VALUES (?, ?)');
        for (const [hash, value] of Object.entries(fixture.messages)) {
          upsert.run('agentKv:blob:' + hash, Buffer.from(value));
        }
        upsert.run('agentKv:blob:' + fixture.meta.latestRootBlobIdHex, Buffer.from(fixture.rootHex, 'hex'));
      } finally { db.close(); }
      await writeFile(metadata, JSON.stringify(fixture.meta));
    };

    await setState(native.first);
    const reader = kit.registration('agents', 'grok')?.externalSessions;
    if (!reader) throw new Error('Registered Grok history is missing');
    const invocation = {
      signal: new AbortController().signal,
      maxSerializedBytes: 512 * 1024,
      managedEndpointRead: async () => { throw new Error('Expected local SQLite'); },
    } as AgentExternalSessionsInvocation;
    const source = { kind: 'grokHome' };
    const request = { ...invocation, source, maxItems: 10, remoteSessionId: id };
    expect(await reader.listCandidates(request)).toMatchObject({
      ok: true, value: { candidates: [{ remoteSessionId: id, cwd: '/fixture/grok-build' }] },
    });
    expect(await reader.resolveSource(request)).toMatchObject({ ok: true, value: { accountingSource: {
      watchFileChanges: { files: expect.arrayContaining([database, database + '-wal', metadata]) },
    } } });
    expect(await reader.resolveLinkIdentity(request)).toMatchObject({
      ok: true, value: { source, remoteSessionId: id },
    });
    const first = await reader.pageTranscript({ ...request, direction: 'older' });
    expect(first).toMatchObject({ ok: true, value: {
      items: [
        { raw: { role: 'user', content: { text: 'Reply with requested marker. EXTERNAL_READER_CAPTURE_FIRST' } } },
        { raw: { role: 'agent', content: { agentId: 'grok', data: { message: 'EXTERNAL_READER_REPLY_FIRST' } } } },
      ],
    } });
    if (!first.ok || !first.value.tailCursor) throw new Error('Expected original snapshot');
    await expect(reader.listCandidates({ ...request, searchTarget: 'content', searchTerm: 'EXTERNAL_READER_REPLY_FIRST' }))
      .resolves.toMatchObject({ ok: true, value: { candidates: [{ remoteSessionId: id, match: { sourceItemId: first.value.items[1]?.id } }], contentCoverage: 'complete' } });
    const cursor = first.value.tailCursor;
    await expect(reader.readAfterTranscript({ ...request, cursor }))
      .resolves.toMatchObject({ ok: true, value: { outcome: 'already_current' } });
    await setState(native.second);
    const update = await reader.readAfterTranscript({ ...request, cursor });
    expect(update).toMatchObject({ ok: true, value: { outcome: 'advanced', items: [
      { raw: { role: 'user', content: { text: 'Reply with requested marker. EXTERNAL_READER_CAPTURE_SECOND' } } },
      { raw: { role: 'agent', content: { data: { message: 'EXTERNAL_READER_REPLY_SECOND' } } } },
    ] } });
    if (!update.ok || update.value.outcome !== 'advanced') throw new Error('Expected appended turns');
    const after = await reader.pageTranscript({ ...request, direction: 'older', maxItems: 2 });
    expect(after).toMatchObject({ ok: true, value: { items: update.value.items, hasMore: true } });
    await setState(native.first);
    await expect(reader.readAfterTranscript({ ...request, cursor: update.value.nextCursor }))
      .resolves.toMatchObject({ ok: true, value: { outcome: 'gap_or_cursor_expired' } });

    const appendToFirst = async (record: unknown) => {
      const message = JSON.stringify(record);
      const messageHash = createHash('sha256').update(message).digest('hex');
      const rootBlob = Buffer.concat([Buffer.from(native.first.rootHex, 'hex'), Buffer.from([10, 32]), Buffer.from(messageHash, 'hex')]);
      await setState({
        meta: { ...native.first.meta, latestRootBlobIdHex: createHash('sha256').update(rootBlob).digest('hex') },
        rootHex: rootBlob.toString('hex'),
        messages: { [messageHash]: message },
      });
    };
    await appendToFirst({ role: 'assistant', content: [{ type: 'future-native-shape' }] });
    const expectedFailure = { ok: true, value: { outcome: 'read_failed', diagnostics: [
      { code: 'unsupported_native_record', severity: 'required', count: 1, positions: [] },
    ] } };
    await expect(reader.readAfterTranscript({ ...request, cursor })).resolves.toEqual(expectedFailure);
    await expect(reader.readAfterTranscript({
      ...request, cursor,
      maxSerializedBytes: Math.max(Buffer.byteLength(JSON.stringify(expectedFailure)), Buffer.byteLength(cursor)),
    })).resolves.toEqual(expectedFailure);

    await appendToFirst({ role: 'system', content: 'Excluded system entry' });
    const silentAdvance = await reader.readAfterTranscript({ ...request, cursor });
    expect(silentAdvance).toMatchObject({ ok: true, value: {
      outcome: 'advanced', items: [], hasMore: false, diagnostics: [
        { code: 'non_transcript_record_skipped', severity: 'benign', count: 1, positions: [] },
      ],
    } });
    if (!silentAdvance.ok || silentAdvance.value.outcome !== 'advanced') throw new Error('Expected silent advance');
    expect(silentAdvance.value.nextCursor).not.toBe(cursor);
    await expect(reader.readAfterTranscript({ ...request, cursor: silentAdvance.value.nextCursor }))
      .resolves.toEqual({ ok: true, value: { outcome: 'already_current' } });

    // Unknown protobuf field on the root changes its identity without adding a transcript record.
    const renewedRoot = Buffer.concat([Buffer.from(native.first.rootHex, 'hex'), Buffer.from([16, 1])]);
    await setState({
      meta: { ...native.first.meta, latestRootBlobIdHex: createHash('sha256').update(renewedRoot).digest('hex') },
      rootHex: renewedRoot.toString('hex'),
      messages: {},
    });
    const renewal = await reader.readAfterTranscript({ ...request, cursor });
    expect(renewal).toMatchObject({ ok: true, value: {
      outcome: 'advanced', items: [], hasMore: false, diagnostics: [
        { code: 'native_frontier_renewed', severity: 'benign', count: 1, positions: [] },
      ],
    } });
  } finally {
    await kit.dispose();
    vi.unstubAllEnvs();
    await rm(home, { recursive: true, force: true });
  }
});
