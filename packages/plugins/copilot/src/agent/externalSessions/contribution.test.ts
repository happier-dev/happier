import { appendFile, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AgentExternalSessionTranscriptRawRecordSchema } from '@happier-dev/plugin-sdk/sessions/external';
import type { AgentExternalSessionsContribution } from '@happier-dev/plugin-sdk/sessions/external';
import { createReducer, reducer } from '../../../../../session-core/src/reducer/reducer.js';
import { normalizeExternalSessionTranscriptMessages } from '../../../../../../apps/ui/sources/sync/runtime/external/normalizeExternalSessionTranscriptMessages.js';

import { COPILOT_PLUGIN } from '../../manifest.js';

const directories: string[] = [];
afterEach(async () => { vi.restoreAllMocks(); await Promise.all(directories.splice(0).map(path => rm(path, { recursive: true, force: true }))); });
async function fixture(fileName = 'copilot-v1-events.jsonl', nativeId = 'native') {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'happier-copilot-reader-')));
  directories.push(directory);
  const homeDir = join(directory, '.copilot');
  const file = join(homeDir, 'session-state', nativeId, 'events.jsonl');
  await mkdir(join(homeDir, 'session-state', nativeId), { recursive: true });
  const body = await readFile(new URL(`./__fixtures__/${fileName}`, import.meta.url), 'utf8');
  await writeFile(file, body);
  let registered: AgentExternalSessionsContribution | undefined;
  await COPILOT_PLUGIN.activate({ agents: { register() {}, registerExternalSessionObservation() {}, registerExternalSessions(_id: string, contribution: AgentExternalSessionsContribution) {
    registered = contribution;
  } } } as never);
  expect(registered).toBeDefined();
  const reader = registered!;
  const request = { source: { kind: 'copilotHome', homeDir }, signal: new AbortController().signal,
    maxItems: 100, maxSerializedBytes: 1024 * 1024,
    exec: {} as never, managedEndpointRead: async () => { throw new Error('No vendor server is part of this reader'); },
    // The packaged process is the only controlled boundary. Real decoding and
    // matching must still reject metadata and decode escaped body text.
    ripgrep: { run: async ({ paths }: { paths: readonly string[] }) => ({ exitCode: 0, stdout: paths.join('\0') + '\0', stderr: '' }) } };
  return { directory, file, homeDir, reader, request, body };
}
function row(id: string, text: string) {
  return JSON.stringify({ type: 'user.message', id, timestamp: '2026-10-20T10:00:00Z', data: { content: text } }) + '\n';
}

describe('Copilot native event history contribution', () => {
  it('renders a tool output search hit when the call and result are on separate pages', async () => {
    const { reader, request } = await fixture();
    const search = await reader.listCandidates({ ...request, searchTarget: 'content', searchTerm: 'settled tool output' });
    const hit = search.ok ? search.value.candidates[0]?.match : undefined;
    expect(hit?.sourceItemId).toBe('result');
    const session = { ...request, remoteSessionId: 'native', direction: 'older' as const };
    const latest = await reader.pageTranscript({ ...session, maxItems: 3 });
    expect(latest).toMatchObject({ ok: true, value: { items: [{ id: hit?.sourceItemId }] } });
    if (!latest.ok || !latest.value.nextCursor) throw new Error('Missing older tool call page');
    const older = await reader.pageTranscript({ ...session, cursor: latest.value.nextCursor });
    if (!older.ok) throw new Error(older.code);
    const state = createReducer();
    reducer(state, normalizeExternalSessionTranscriptMessages(older.value.items));
    const { messages } = reducer(state, normalizeExternalSessionTranscriptMessages(latest.value.items));
    expect(messages).toEqual(expect.arrayContaining([expect.objectContaining({
      kind: 'tool-call', realID: 'tool', tool: expect.objectContaining({ id: 'call', result: 'settled tool output' }),
    })]));
  });

  it.each(['older', 'newer', 'follow'] as const)('shortens an over-budget %s envelope without skipping records', async operation => {
    const { reader, request, file, body } = await fixture();
    if (operation === 'newer') await writeFile(file, body.split('\n')[0] + '\n');
    const session = { ...request, remoteSessionId: 'native', maxItems: operation === 'newer' ? 3 : 2 };
    const initial = await reader.pageTranscript({ ...session, direction: 'older' });
    if (!initial.ok || !initial.value.tailCursor) throw new Error('Missing original tail');
    await appendFile(file, row('first', 'a'.repeat(2800)) + row('second', 'b'.repeat(2800)));
    const read = (maxSerializedBytes: number, cursor?: string) => operation === 'follow'
      ? reader.readAfterTranscript({ ...session, maxSerializedBytes, cursor: cursor ?? initial.value.tailCursor! })
      : reader.pageTranscript({ ...session, direction: operation, maxSerializedBytes, cursor });
    const wide = await read(request.maxSerializedBytes);
    expect(wide).toMatchObject({ ok: true, value: { items: [{ id: 'first' }, { id: 'second' }] } });
    const budget = Buffer.byteLength(JSON.stringify(wide)) - 1;
    const first = await read(budget);
    expect(first).toMatchObject({ ok: true, value: {
      items: [{ id: operation === 'older' ? 'second' : 'first' }], hasMore: true, nextCursor: expect.any(String),
    } });
    if (!first.ok || !('nextCursor' in first.value) || !first.value.nextCursor) throw new Error('Missing fitted continuation');
    expect(await read(budget, first.value.nextCursor)).toMatchObject({ ok: true, value: {
      items: [{ id: operation === 'older' ? 'first' : 'second' }],
      ...(operation === 'older' ? {} : { hasMore: false }),
    } });
    const singleton = await read(operation === 'newer' ? 3250 : 3000);
    expect(singleton).toMatchObject({ ok: false, code: 'agent_error', retryable: false });
  });

  it('browses and imports a Copilot 1.0.123 conversation, then follows its resumed turn', async () => {
    const remoteSessionId = '38c772d9-22be-4e69-b733-2e7f9595662f';
    const { reader, request, file } = await fixture('copilot-1.0.123-initial.jsonl', remoteSessionId);
    const session = { ...request, remoteSessionId };
    expect(await reader.listCandidates({ ...request, searchTarget: 'content', searchTerm: 'Happier history fixture' }))
      .toMatchObject({ ok: true, value: { contentCoverage: 'complete',
        candidates: [{ remoteSessionId, match: { snippet: expect.stringContaining('Happier history fixture') } }],
      } });
    expect(await reader.resolveLinkIdentity(session)).toMatchObject({ ok: true, value: { remoteSessionId } });
    const page = await reader.pageTranscript({ ...session, direction: 'older' });
    expect(page).toMatchObject({ ok: true, value: { items: [
      { raw: { role: 'user', content: { text: expect.stringContaining('Happier history fixture') } } },
      { raw: { role: 'agent', content: { data: { message: 'Happier history fixture' } } } },
    ] } });
    if (!page.ok || !page.value.tailCursor) throw new Error('Current Copilot session had no tail cursor');
    expect(page.value.diagnostics ?? []).toEqual([]);
    await appendFile(file, await readFile(new URL('./__fixtures__/copilot-1.0.123-append.jsonl', import.meta.url)));
    const after = await reader.readAfterTranscript({ ...session, cursor: page.value.tailCursor });
    expect(after).toMatchObject({ ok: true, value: { outcome: 'advanced', hasMore: false, items: [
      { raw: { role: 'user', content: { text: expect.stringContaining('Happier history follow fixture') } } },
      { raw: { role: 'agent', content: { data: { message: 'Happier history follow fixture' } } } },
    ] } });
    if (!after.ok || after.value.outcome !== 'advanced') throw new Error('Current Copilot session could not be followed');
    expect(await reader.readAfterTranscript({ ...session, cursor: after.value.nextCursor }))
      .toMatchObject({ ok: true, value: { outcome: 'already_current' } });
  });

  it.each(['page', 'follow'] as const)('keeps the scanner malformed UTF-8 diagnostic in %s', async operation => {
    const f = await fixture();
    const request = { ...f.request, remoteSessionId: 'native' };
    const initial = await f.reader.pageTranscript({ ...request, direction: 'older' });
    if (!initial.ok || !initial.value.tailCursor) throw new Error('Expected the original tail');
    await appendFile(f.file, Buffer.from([0xc3, 0x28, 0x0a]));
    const result = operation === 'page' ? await f.reader.pageTranscript({ ...request, direction: 'older' })
      : await f.reader.readAfterTranscript({ ...request, cursor: initial.value.tailCursor });
    expect(result).toMatchObject({ ok: true, value: {
      diagnostics: [{ code: 'malformed_source_utf8', severity: 'required', count: 1, positions: [expect.any(Number)] }],
    } });
    if (operation === 'page') expect(result).not.toMatchObject({ value: { truncated: true } });
  });


  it.each(['page', 'follow'] as const)('preserves an actionable record-limit failure for %s reads', async operation => {
    const { reader, request, file } = await fixture();
    const initial = await reader.pageTranscript({ ...request, remoteSessionId: 'native', direction: 'older' });
    if (!initial.ok || !initial.value.tailCursor) throw new Error(JSON.stringify(initial));
    await appendFile(file, JSON.stringify({ type: 'user.message', id: 'oversized', timestamp: '2026-10-20T10:00:00Z', data: { content: 'after' }, padding: 'x'.repeat(9 * 1024 * 1024) }) + '\n');
    const result = operation === 'page' ? await reader.pageTranscript({ ...request, remoteSessionId: 'native', direction: 'older' })
      : await reader.readAfterTranscript({ ...request, remoteSessionId: 'native', cursor: initial.value.tailCursor });
    expect(result).toMatchObject({ ok: false, code: 'JSONL_RECORD_TOO_LARGE', retryable: false, message: expect.stringContaining('JSONL') });
  });
  it('finds decoded body phrases, tool output and long Unicode text, excluding metadata and deltas', async () => {
    const { reader, request, file } = await fixture();
    const metadata = await reader.listCandidates(request);
    if (!metadata.ok) throw new Error(metadata.code);
    expect(metadata.value.candidates).toHaveLength(1);
    for (const candidate of metadata.value.candidates) {
      expect(Number.isSafeInteger(candidate.updatedAtMs)).toBe(true);
      expect(Number.isSafeInteger(candidate.createdAtMs)).toBe(true);
    }
    for (const query of ['body-only phrase', '"quotes"\n東京', 'settled tool output']) {
      const result = await reader.listCandidates({ ...request, searchTarget: 'content', searchTerm: query });
      expect(result).toMatchObject({ ok: true, value: { contentCoverage: 'complete', candidates: [{ remoteSessionId: 'native', match: { snippet: expect.stringContaining(query) } }] } });
    }
    for (const query of ['metadata-only phrase', 'delta-only duplicate', 'model-only transformed input', 'internal compaction summary']) {
      expect(await reader.listCandidates({ ...request, searchTarget: 'content', searchTerm: query })).toMatchObject({ ok: true, value: { candidates: [], contentCoverage: 'complete' } });
    }
    await appendFile(file, row('long', 'x'.repeat(100_000) + ' long body 東京 end'));
    expect(await reader.listCandidates({ ...request, searchTarget: 'content', searchTerm: 'long body 東京 end' })).toMatchObject({ ok: true, value: { candidates: [{ match: { sourceItemId: 'long', snippet: expect.stringContaining('long body 東京 end') } }] } });
  });

  it('pages stable source locators, appends after compaction/resume once and refuses rewritten history', async () => {
    const { reader, request, file } = await fixture();
    const page = await reader.pageTranscript({ ...request, remoteSessionId: 'native', direction: 'older' });
    expect(page.ok).toBe(true);
    if (!page.ok) return;
    expect(page.value.items.map(item => item.id)).toEqual(['user', 'answer', 'tool', 'result']);
    for (const item of page.value.items) expect(AgentExternalSessionTranscriptRawRecordSchema.safeParse(item.raw).success).toBe(true);
    const cursor = page.value.tailCursor!;
    expect(await reader.readAfterTranscript({ ...request, remoteSessionId: 'native', cursor })).toMatchObject({ ok: true, value: { outcome: 'already_current' } });
    await appendFile(file, row('appended', 'garnet appended native message'));
    const after = await reader.readAfterTranscript({ ...request, remoteSessionId: 'native', cursor });
    expect(after).toMatchObject({ ok: true, value: { outcome: 'advanced', items: [{ id: 'appended' }], hasMore: false } });
    if (!after.ok || after.value.outcome !== 'advanced') return;
    expect(await reader.readAfterTranscript({ ...request, remoteSessionId: 'native', cursor: after.value.nextCursor })).toMatchObject({ ok: true, value: { outcome: 'already_current' } });
    const body = await readFile(file, 'utf8');
    await writeFile(file, body.replace('body-only phrase', 'rewritten phrase'));
    expect(await reader.readAfterTranscript({ ...request, remoteSessionId: 'native', cursor: after.value.nextCursor })).toMatchObject({ ok: true, value: { outcome: 'source_replaced' } });
    expect(await reader.listCandidates({ ...request, searchTarget: 'content', searchTerm: 'body-only phrase' })).toMatchObject({ ok: true, value: { candidates: [] } });
  });

  it('refuses an unknown transcript version while reporting partial search coverage', async () => {
    const { reader, request, file, body } = await fixture();
    await writeFile(file, body.replace('"version":1', '"version":99'));
    expect(await reader.listCandidates({ ...request, searchTarget: 'content', searchTerm: 'body-only phrase' })).toMatchObject({ ok: true, value: { candidates: [], contentCoverage: 'partial' } });
    await expect(reader.pageTranscript({ ...request, remoteSessionId: 'native', direction: 'older' }))
      .resolves.toMatchObject({ ok: false, code: 'format_unsupported', retryable: false });
  });

  it('opens a supported conversation with no messages', async () => {
    const { reader, request, file, body } = await fixture();
    await writeFile(file, body.split('\n')[0] + '\n');
    await expect(reader.pageTranscript({ ...request, remoteSessionId: 'native', direction: 'older' }))
      .resolves.toMatchObject({ ok: true, value: { items: [], hasMore: false } });
  });

  it('keeps the readable messages before a torn tail and follows it once complete', async () => {
    const { reader, request, file, body } = await fixture();
    await writeFile(file, body + '{"type":"user.message","id":"torn","data":{"content":');
    expect(await reader.listCandidates({ ...request, searchTarget: 'content', searchTerm: 'unwritten suffix', scanDeadlineAtMs: Date.now() + 100 }))
      .toMatchObject({ ok: true, value: { candidates: [], contentCoverage: 'partial' } });
    const page = await reader.pageTranscript({ ...request, remoteSessionId: 'native', direction: 'older' });
    if (!page.ok) throw new Error('Expected readable history before torn tail');
    expect(page.value.items.map(item => item.id)).toEqual(['user', 'answer', 'tool', 'result']);
    expect(page.value.diagnostics).toEqual(expect.arrayContaining([expect.objectContaining({ severity: 'required' })]));
    expect(await reader.readAfterTranscript({ ...request, remoteSessionId: 'native', cursor: page.value.tailCursor! }))
      .toMatchObject({ ok: true, value: { outcome: 'advanced', items: [], hasMore: false, diagnostics: [{ severity: 'required' }] } });
    await appendFile(file, '"completed sapphire"}}\n');
    expect(await reader.readAfterTranscript({ ...request, remoteSessionId: 'native', cursor: page.value.tailCursor! })).toMatchObject({ ok: true, value: { outcome: 'advanced', items: [{ id: 'torn' }] } });
  });

  it('yields advancing query-bound continuations and does not lose a slow file prefix', async () => {
    const { reader, request, file } = await fixture();
    await appendFile(file, row('last', 'late-only needle'));
    let cursor: string | undefined;
    let found = false;
    const seen = new Set<string>();
    for (let iteration = 0; iteration < 20 && !found; iteration += 1) {
      const result = await reader.listCandidates({ ...request, maxItems: 1, searchTarget: 'content', searchTerm: 'late-only needle',
        scanDeadlineAtMs: Date.now() - 1, ...(cursor ? { cursor } : {}) });
      if (!result.ok) throw new Error(result.code);
      found = result.value.candidates.some(item => item.match?.sourceItemId === 'last');
      if (!found) {
        expect(result.value.contentCoverage).toBe('partial');
        expect(result.value.nextCursor).toBeTruthy();
        expect(seen.has(result.value.nextCursor!)).toBe(false);
        seen.add(result.value.nextCursor!); cursor = result.value.nextCursor!;
      }
    }
    expect(found).toBe(true);
    expect(await reader.listCandidates({ ...request, cursor, searchTarget: 'content', searchTerm: 'other query' })).toMatchObject({ ok: false, code: 'source_invalid' });
  });

  it('observes the source and refuses absent, escaped and cancelled reads', async () => {
    const { reader, request, file, directory, homeDir } = await fixture();
    expect(await reader.resolveSource(request)).toMatchObject({ ok: true, value: { accountingSource: { changeObservation: 'watch_file_changes', watchFileChanges: { files: [file] } } } });
    expect(await reader.resolveSource({ ...request, includeAccountingSource: false })).toEqual({ ok: true, value: { source: request.source } });
    expect(await reader.pageTranscript({ ...request, remoteSessionId: '../outside', direction: 'older' })).toMatchObject({ ok: false, code: 'source_invalid' });
    expect(await reader.pageTranscript({ ...request, remoteSessionId: 'native', direction: 'older', cursor: 'malformed' })).toMatchObject({ ok: false, code: 'invalid_request' });
    expect(await reader.listCandidates({ ...request, cursor: 'malformed' })).toMatchObject({ ok: false, code: 'invalid_request' });
    const outside = join(directory, 'outside'); await mkdir(outside);
    await writeFile(join(outside, 'events.jsonl'), await readFile(file));
    await symlink(outside, join(homeDir, 'session-state', 'escaped'), 'dir');
    expect(await reader.pageTranscript({ ...request, remoteSessionId: 'escaped', direction: 'older' })).toMatchObject({ ok: false, code: 'source_invalid' });
    const abort = new AbortController(); abort.abort();
    expect(await reader.listCandidates({ ...request, signal: abort.signal })).toMatchObject({ ok: false, code: 'cancelled' });
    const prior = await reader.pageTranscript({ ...request, remoteSessionId: 'native', direction: 'older' });
    if (!prior.ok) throw new Error(prior.code);
    await rm(homeDir, { recursive: true });
    expect(await reader.listCandidates(request)).toMatchObject({ ok: false, code: 'unavailable' });
    expect(await reader.readAfterTranscript({ ...request, remoteSessionId: 'native', cursor: prior.value.tailCursor! }))
      .toMatchObject({ ok: false, code: 'unavailable' });
  });
});
