import { spawnSync } from 'node:child_process';
import { appendFile, chmod, mkdtemp, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentExternalSessionsContribution, AgentExternalSessionsInvocation } from '@happier-dev/plugin-sdk/sessions/external';
import { AgentExternalSessionTranscriptRawRecordSchema } from '@happier-dev/plugin-sdk/sessions/external';
import { activate, PLUGIN_MANIFEST } from '../../manifest.js';
import { createGrokNativeHistoryFixture } from './__fixtures__/grokNative.test-support.js';

const roots: string[] = [];
afterEach(async () => { vi.restoreAllMocks(); vi.unstubAllEnvs(); await Promise.all(roots.splice(0).map(path => rm(path, { recursive: true, force: true }))); });
async function setup() {
  const home = await mkdtemp(join(tmpdir(), 'happier-grok-reader-')); roots.push(home);
  const f = await createGrokNativeHistoryFixture(home);
  vi.stubEnv('HOME', home); vi.stubEnv('USERPROFILE', home); vi.stubEnv('GROK_HOME', join(home, '.grok'));
  const registered: AgentExternalSessionsContribution[] = [];
  await activate({ connectedAccounts: { register: () => {} }, agents: { register: () => {}, registerExternalSessions: (_id: string, reader: AgentExternalSessionsContribution) => registered.push(reader), registerExternalSessionObservation: () => {} } } as Parameters<typeof activate>[0]);
  expect(registered, 'Grok native reader must be registered through activate').toHaveLength(1);
  const invocation = { signal: new AbortController().signal, maxSerializedBytes: 1_048_576,
    exec: { run: async () => { throw new Error('No vendor command'); } },
    managedEndpointRead: async () => { throw new Error('No vendor server'); },
    ripgrep: { run: async () => { throw new Error('Decoded source is the search authority'); } },
  } as AgentExternalSessionsInvocation;
  return { ...f, reader: registered[0]!, request: { ...invocation, source: { kind: 'grokHome' }, maxItems: 100 } };
}

describe('registered Grok native history', () => {
  it('finds multiline text across legacy blocks with a working raw prefilter', async () => {
    const f = await setup();
    await f.writeRecords([{ type: 'assistant', content: [
      { type: 'text', text: 'one part' }, { type: 'text', text: 'two parts' },
    ] }]);
    const unsupported = await createGrokNativeHistoryFixture(join(f.root, '..', '..'), '22222222-2222-4222-8222-222222222222');
    await unsupported.writeRecords([{ type: 'reasoning', content: 'unsupported content' }]);
    const run = vi.fn<AgentExternalSessionsInvocation['ripgrep']['run']>(async ({ args, paths }) => {
      const result = spawnSync('rg', [...args, '--', ...paths], { encoding: 'utf8' });
      if (result.error) throw result.error;
      if (result.status === null) throw new Error('ripgrep did not exit normally');
      return { exitCode: result.status, stdout: result.stdout, stderr: result.stderr };
    });
    const request = { ...f.request, ripgrep: { run }, searchTarget: 'content' as const };
    const single = await f.reader.listCandidates({ ...request, searchTerm: 'one part' });
    expect(single).toMatchObject({ ok: true, value: { candidates: [{ remoteSessionId: f.id }], contentCoverage: 'complete' } });
    expect(run).toHaveResolvedWith(expect.objectContaining({ exitCode: 0 }));
    expect(await f.reader.listCandidates({ ...request, searchTerm: 'one part\ntwo parts' }))
      .toMatchObject({ ok: true, value: { candidates: [{ remoteSessionId: f.id }], contentCoverage: 'partial' } });
  });

  it('matches metadata within a field without stitching together a title and path', async () => {
    const f = await setup();
    for (const searchTerm of ['NATIVE CONVERSATION', 'LONG-CWD', f.id]) {
      await expect(f.reader.listCandidates({ ...f.request, searchTarget: 'metadata', searchTerm }))
        .resolves.toMatchObject({ ok: true, value: { candidates: [{ remoteSessionId: f.id }] } });
    }
    await expect(f.reader.listCandidates({ ...f.request, searchTarget: 'metadata', searchTerm: 'conversation\n/workspace' }))
      .resolves.toMatchObject({ ok: true, value: { candidates: [] } });
  });

  it('continues a released v1 cursor without replaying its captured prefix', async () => {
    const f = await setup();
    const info = await stat(f.historyPath, { bigint: true });
    const cursor = Buffer.from(JSON.stringify({
      v: 1,
      root: f.root,
      id: f.id,
      identity: `${info.dev}:${info.ino}:${info.birthtimeNs}`,
      count: 1,
      position: 1,
      prefix: 'qai0QdlqOYq99hCImuq34jUMoBwo1Vfi4_lht9b1fmo',
    })).toString('base64url');

    const next = await f.reader.readAfterTranscript({ ...f.request, remoteSessionId: f.id, cursor });
    expect(next).toMatchObject({ ok: true, value: { outcome: 'advanced', items: [{
      raw: { content: { data: { message: expect.stringContaining('distantbody') } } },
    }] } });
    if (!next.ok || next.value.outcome !== 'advanced') throw new Error('Expected to advance a released Grok cursor');
    expect(await f.reader.readAfterTranscript({ ...f.request, remoteSessionId: f.id, cursor: next.value.nextCursor }))
      .toMatchObject({ ok: true, value: { outcome: 'already_current' } });
  });

  it('preserves the scanner diagnostic for malformed UTF-8 in the page and tail', async () => {
    const f = await setup();
    const request = { ...f.request, remoteSessionId: f.id };
    const before = await f.reader.pageTranscript({ ...request, direction: 'older' });
    if (!before.ok || !before.value.tailCursor) throw new Error('Expected an intact Grok tail');
    const { size } = await stat(f.historyPath);
    await appendFile(f.historyPath, Buffer.from([0xff, 0x0a]));
    const diagnostics = [{ code: 'malformed_source_utf8', severity: 'required', count: 1, positions: [size] }];
    expect.soft(await f.reader.pageTranscript({ ...request, direction: 'older' }))
      .toMatchObject({ ok: true, value: { diagnostics } });
    expect.soft(await f.reader.readAfterTranscript({ ...request, cursor: before.value.tailCursor }))
      .toMatchObject({ ok: true, value: { outcome: 'read_failed', diagnostics } });
  });
  it('withholds unsupported internal records and tool arguments from native transcript prose', async () => {
    const f = await setup();
    // Exploratory schema-shaped cases extending the characterized upstream
    // fixture. They are not recorded native Grok events.
    await f.writeRecords([
      { type: 'system', content: 'private system instructions' },
      { type: 'reasoning', content: 'private reasoning' },
      { type: 'assistant', content: [{ type: 'thinking', thinking: 'private thought' }] },
      { type: 'assistant', content: [{ type: 'tool_use', id: 'call', name: 'shell', input: { command: 'private tool arguments' } }, { type: 'text', text: 'The task is complete.' }] },
    ]);
    const page = await f.reader.pageTranscript({ ...f.request, remoteSessionId: f.id, direction: 'older' });
    expect(page).toMatchObject({ ok: true, value: { truncated: true } });
    expect(JSON.stringify(page)).not.toMatch(/private system|private reasoning|private thought|private tool/);
    expect(page).toMatchObject({ ok: true, value: { items: expect.arrayContaining([
      expect.objectContaining({ raw: { role: 'agent', content: { type: 'acp', agentId: 'grok', data: { type: 'message', message: 'The task is complete.' } } } }),
    ]) } });
    for (const searchTerm of ['private system', 'private reasoning', 'private thought', 'private tool']) {
      expect(await f.reader.listCandidates({ ...f.request, searchTarget: 'content', searchTerm }))
        .toMatchObject({ ok: true, value: { candidates: [], contentCoverage: 'partial' } });
    }
  });

  it('reads legacy assistant text with model and tool call metadata', async () => {
    const f = await setup();
    await f.writeRecords([{
      type: 'assistant',
      content: 'The build is ready.',
      model_id: 'grok-code-fast-1',
      tool_calls: [{ id: 'call-1', name: 'shell', arguments: '{"command":"build output"}' }],
      reasoning_effort: 'high',
    }]);

    await expect(f.reader.pageTranscript({ ...f.request, remoteSessionId: f.id, direction: 'older' }))
      .resolves.toMatchObject({ ok: true, value: { truncated: false, items: [{
        createdAtMs: 0,
        raw: { role: 'agent', content: { data: { message: 'The build is ready.' } } },
      }] } });
    await expect(f.reader.listCandidates({ ...f.request, searchTarget: 'content', searchTerm: 'build is ready' }))
      .resolves.toMatchObject({ ok: true, value: { candidates: [{ remoteSessionId: f.id }], contentCoverage: 'complete' } });
    await expect(f.reader.listCandidates({ ...f.request, searchTarget: 'content', searchTerm: 'build output' }))
      .resolves.toMatchObject({ ok: true, value: { candidates: [], contentCoverage: 'complete' } });
  });

  it('omits synthetic Grok user rows from transcript and content search', async () => {
    const f = await setup();
    await f.writeRecords([
      { type: 'user', content: [{ type: 'text', text: 'Run the build.' }], prompt_index: 1 },
      { type: 'user', content: [{ type: 'text', text: 'Refresh workspace context.' }], synthetic_reason: 'system_reminder' },
    ]);

    await expect(f.reader.pageTranscript({ ...f.request, remoteSessionId: f.id, direction: 'older' }))
      .resolves.toMatchObject({ ok: true, value: { truncated: false, items: [
        { raw: { role: 'user', content: { type: 'text', text: 'Run the build.' } } },
      ] } });
    await expect(f.reader.listCandidates({ ...f.request, searchTarget: 'content', searchTerm: 'workspace context' }))
      .resolves.toMatchObject({ ok: true, value: { candidates: [], contentCoverage: 'complete' } });
  });

  it('searches complete decoded prose, preserves literal tags, excludes tool input and lands on stable transcript locators', async () => {
    const f = await setup();
    const page = await f.reader.pageTranscript({ ...f.request, remoteSessionId: f.id, direction: 'older' });
    expect(page.ok).toBe(true); if (!page.ok) return;
    expect(page.value.items.every(item => AgentExternalSessionTranscriptRawRecordSchema.safeParse(item.raw).success)).toBe(true);
    for (const searchTerm of ['body-only phrase', '"quotes"\n東京', 'distantbody', '<user_query>literal tags</user_query>']) {
      const result = await f.reader.listCandidates({ ...f.request, searchTarget: 'content', searchTerm });
      expect(result).toMatchObject({ ok: true, value: { candidates: [{ remoteSessionId: f.id, match: { snippet: expect.stringContaining(searchTerm) } }], contentCoverage: 'complete' } });
      if (result.ok) expect(page.value.items[result.value.candidates[0]!.match!.messageIndex]!.id).toBe(result.value.candidates[0]!.match!.sourceItemId);
    }
    expect(await f.reader.listCandidates({ ...f.request, searchTarget: 'content', searchTerm: 'metadata-only secret' }))
      .toMatchObject({ ok: true, value: { candidates: [], contentCoverage: 'complete' } });
    expect(PLUGIN_MANIFEST.contributes.agents[0]?.surfaces?.externalSession?.sources[0]?.contentSearch).toBe(true);
  });

  it('observes transcripts and summary sidecars source-wide, and skips inventory for admission-only reads', async () => {
    const f = await setup();
    expect(await f.reader.resolveSource(f.request)).toMatchObject({ ok: true, value: { accountingSource: {
      rootPath: f.root, changeObservation: 'watch_file_changes', watchFileChanges: {
        files: expect.arrayContaining([f.historyPath, f.summaryPath]), topologyDirectories: expect.arrayContaining([f.root, f.dir]),
      },
    } } });
    expect(await f.reader.resolveSource({ ...f.request, includeAccountingSource: false })).toEqual({ ok: true, value: { source: f.request.source } });
    expect(await f.reader.resolveLinkIdentity({ ...f.request, remoteSessionId: f.id })).toMatchObject({ ok: true, value: { remoteSessionId: f.id, source: f.request.source } });
    await rm(f.root, { recursive: true });
    expect(await f.reader.resolveSource({ ...f.request, includeAccountingSource: false })).toEqual({ ok: true, value: { source: f.request.source } });
    expect(await f.reader.resolveSource(f.request)).toMatchObject({ ok: false });
  });

  it('pages, follows append, detects rewind and same-size edits, and binds source and session identity', async () => {
    const f = await setup();
    const first = await f.reader.pageTranscript({ ...f.request, maxItems: 1, remoteSessionId: f.id, direction: 'older' });
    expect(first.ok).toBe(true); if (!first.ok) return;
    const older = await f.reader.pageTranscript({ ...f.request, maxItems: 1, remoteSessionId: f.id, direction: 'older', cursor: first.value.nextCursor! });
    expect(older.ok && older.value.items.length).toBe(1);
    await appendFile(f.historyPath, JSON.stringify({ type: 'assistant', content: 'appended garnet', timestamp: '2026-10-01T10:02:00Z' }) + '\n');
    expect(await f.reader.readAfterTranscript({ ...f.request, remoteSessionId: f.id, cursor: first.value.tailCursor! }))
      .toMatchObject({ ok: true, value: { outcome: 'advanced', items: [{ raw: { content: { data: { message: 'appended garnet' } } } }] } });
    await f.writeRecords(f.records.slice(0, 1));
    expect(await f.reader.readAfterTranscript({ ...f.request, remoteSessionId: f.id, cursor: first.value.tailCursor! }))
      .toMatchObject({ ok: true, value: { outcome: 'gap_or_cursor_expired' } });
    expect(await f.reader.listCandidates({ ...f.request, searchTarget: 'content', searchTerm: 'distantbody' }))
      .toMatchObject({ ok: true, value: { candidates: [], contentCoverage: 'complete' } });
    expect(await f.reader.pageTranscript({ ...f.request, remoteSessionId: '../escape', direction: 'older' })).toMatchObject({ ok: false, code: 'invalid_request' });
    await f.writeRecords([{ ...f.records[0], content: 'replacement prose' }]);
    expect(await f.reader.pageTranscript({ ...f.request, remoteSessionId: f.id, direction: 'older', cursor: first.value.nextCursor! })).toMatchObject({ ok: false, code: 'source_invalid' });
  });

  it('returns explicit partial coverage for mismatched summaries, unknown records and unreadable history', async () => {
    const f = await setup();
    await f.writeRecords([...f.records, { type: 'future_history_rewrite', content: 'hidden phrase' }]);
    expect(await f.reader.listCandidates({ ...f.request, searchTarget: 'content', searchTerm: 'missing' }))
      .toMatchObject({ ok: true, value: { contentCoverage: 'partial' } });
    const page = await f.reader.pageTranscript({ ...f.request, remoteSessionId: f.id, direction: 'older' });
    expect(page.ok && page.value.truncated).toBe(true);
    await writeFile(f.summaryPath, JSON.stringify({ ...f.summary, info: { ...f.summary.info, id: '22222222-2222-4222-8222-222222222222' } }));
    expect(await f.reader.listCandidates({ ...f.request, searchTarget: 'content', searchTerm: 'body-only' }))
      .toMatchObject({ ok: true, value: { candidates: [], contentCoverage: 'partial' } });
    await writeFile(f.summaryPath, JSON.stringify(f.summary)); await rm(f.historyPath);
    expect(await f.reader.listCandidates({ ...f.request, searchTarget: 'content', searchTerm: 'missing' }))
      .toMatchObject({ ok: true, value: { contentCoverage: 'partial' } });
  });

  it('retains progress under equal caller deadlines and rejects a changed query or source', async () => {
    const f = await setup(); let now = Date.now();
    vi.spyOn(Date, 'now').mockImplementation(() => ++now);
    let cursor: string | undefined; let hit = false; let partial = false;
    for (let round = 0; round < 20; round++) {
      const page = await f.reader.listCandidates({ ...f.request, searchTarget: 'content', searchTerm: 'distantbody', scanDeadlineAtMs: now + 1, ...(cursor ? { cursor } : {}) });
      expect(page.ok).toBe(true); if (!page.ok) return;
      partial ||= page.value.contentCoverage === 'partial'; hit ||= page.value.candidates.length > 0;
      if (!page.value.nextCursor) { cursor = undefined; break; }
      expect(await f.reader.listCandidates({ ...f.request, searchTarget: 'content', searchTerm: 'other', cursor: page.value.nextCursor })).toMatchObject({ ok: false, code: 'source_invalid' });
      const nativeHome = process.env.GROK_HOME;
      vi.stubEnv('GROK_HOME', join(f.dir, 'different-native-home'));
      expect(await f.reader.listCandidates({ ...f.request, searchTarget: 'content', searchTerm: 'distantbody', cursor: page.value.nextCursor })).toMatchObject({ ok: false, code: 'source_invalid' });
      vi.stubEnv('GROK_HOME', nativeHome);
      expect(page.value.nextCursor).not.toBe(cursor); cursor = page.value.nextCursor;
    }
    expect(partial).toBe(true); expect(hit).toBe(true); expect(cursor).toBeUndefined();
    const controller = new AbortController(); controller.abort();
    expect(await f.reader.listCandidates({ ...f.request, signal: controller.signal })).toMatchObject({ ok: false, code: 'cancelled' });
  });

  it('pages candidate and transcript replies within the caller byte budget without dropping remaining candidates', async () => {
    const f = await setup();
    for (let index = 2; index <= 6; index++) await createGrokNativeHistoryFixture(join(f.root, '..', '..'), `11111111-1111-4111-8111-11111111111${index}`);
    let cursor: string | undefined; const ids: string[] = [];
    for (let round = 0; round < 10; round++) {
      const page = await f.reader.listCandidates({ ...f.request, maxSerializedBytes: 1000, ...(cursor ? { cursor } : {}) });
      expect(page.ok).toBe(true); if (!page.ok) return;
      expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThanOrEqual(1000);
      ids.push(...page.value.candidates.map(item => item.remoteSessionId));
      if (!page.value.nextCursor) break;
      cursor = page.value.nextCursor;
    }
    expect(ids).toHaveLength(6); expect(new Set(ids).size).toBe(6);
    await f.writeRecords(Array.from({ length: 20 }, (_, index) => ({ type: 'user', content: `message ${index}`, timestamp: '2026-10-01T10:01:00Z' })));
    // Cursor bytes include the platform's temporary root. Use the actual
    // one-item envelope rather than a path-length-dependent byte guess.
    const single = await f.reader.pageTranscript({ ...f.request, maxItems: 1, remoteSessionId: f.id, direction: 'older' });
    expect(single.ok).toBe(true);
    const maxSerializedBytes = Buffer.byteLength(JSON.stringify(single));
    const page = await f.reader.pageTranscript({ ...f.request, maxSerializedBytes, remoteSessionId: f.id, direction: 'older' });
    expect(page).toMatchObject({ ok: true, value: { hasMore: true } });
    expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThanOrEqual(maxSerializedBytes);
  });

  it('rejects same-size prefix rewrites and physical path escapes', async () => {
    const f = await setup();
    const page = await f.reader.pageTranscript({ ...f.request, remoteSessionId: f.id, direction: 'older' });
    expect(page.ok).toBe(true); if (!page.ok) return;
    await f.writeRecords([{ ...f.records[0], content: [{ type: 'text', text: 'A body-only PHRASE with "quotes"\n東京 café' }] }, ...f.records.slice(1)]);
    expect(await f.reader.readAfterTranscript({ ...f.request, remoteSessionId: f.id, cursor: page.value.tailCursor! }))
      .toMatchObject({ ok: true, value: { outcome: 'gap_or_cursor_expired' } });
    await rm(f.historyPath); await symlink(join(f.dir, '..', '..', '..'), f.historyPath);
    expect(await f.reader.pageTranscript({ ...f.request, remoteSessionId: f.id, direction: 'older' })).toMatchObject({ ok: false, code: 'source_invalid' });
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('does not turn an unreadable retained source into authoritative disappearance', async () => {
    const f = await setup();
    const page = await f.reader.pageTranscript({ ...f.request, remoteSessionId: f.id, direction: 'older' });
    expect(page.ok).toBe(true); if (!page.ok) return;
    await chmod(f.summaryPath, 0);
    expect(await f.reader.readAfterTranscript({ ...f.request, remoteSessionId: f.id, cursor: page.value.tailCursor! }))
      .toMatchObject({ ok: false, code: 'source_unreachable' });
  });

  it('preserves the retained source when its summary or entire storage root is unavailable', async () => {
    const f = await setup();
    const page = await f.reader.pageTranscript({ ...f.request, remoteSessionId: f.id, direction: 'older' });
    expect(page.ok).toBe(true); if (!page.ok) return;
    await rm(f.summaryPath);
    expect(await f.reader.readAfterTranscript({ ...f.request, remoteSessionId: f.id, cursor: page.value.tailCursor! }))
      .toMatchObject({ ok: false, code: 'source_unreachable' });
    await rm(f.root, { recursive: true });
    expect(await f.reader.readAfterTranscript({ ...f.request, remoteSessionId: f.id, cursor: page.value.tailCursor! }))
      .toMatchObject({ ok: false, code: 'source_unreachable' });
  });

  it('counts the exact terminal coverage envelope at the reply-byte boundary', async () => {
    const f = await setup();
    for (let index = 2; index <= 6; index++) {
      const other = await createGrokNativeHistoryFixture(join(f.root, '..', '..'), `11111111-1111-4111-8111-11111111111${index}`);
      // The last valid native candidate must exceed cursor overhead; otherwise
      // the earlier page's continuation closes the page before the boundary.
      if (index === 6) await writeFile(other.summaryPath, JSON.stringify({ ...other.summary, generated_title: 'A renamed native conversation '.repeat(30) }));
    }
    const complete = await f.reader.listCandidates(f.request);
    expect(complete).toMatchObject({ ok: true, value: { nextCursor: null, searchIncomplete: false } });
    const maxSerializedBytes = Buffer.byteLength(JSON.stringify(complete)) - 1;
    const page = await f.reader.listCandidates({ ...f.request, maxSerializedBytes });
    expect(page).toMatchObject({ ok: true, value: { nextCursor: expect.any(String) } });
    expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThanOrEqual(maxSerializedBytes);
  });
});
