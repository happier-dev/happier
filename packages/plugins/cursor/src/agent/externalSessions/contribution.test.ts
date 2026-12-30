import { appendFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as nativeFs from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentExternalSessionsListCandidatesRequest, AgentExternalSessionsResult } from '@happier-dev/plugin-sdk/sessions/external';
import { cursorExternalSessionsContribution as contribution } from './contribution.js';
import { cursorFixtureRow, CURSOR_FIXTURE_ID, writeCursorNativeFixture } from './__fixtures__/native.test-support.js';

import { writeCursorCliStore } from './__fixtures__/cliStore.test-support.js';

const nativeDirectoryReads = vi.hoisted(() => ({ paths: [] as string[], opens: [] as string[] }));
vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    readdir: ((path: Parameters<typeof actual.readdir>[0], ...rest: unknown[]) => {
      nativeDirectoryReads.paths.push(String(path));
      return (actual.readdir as (...args: unknown[]) => unknown)(path, ...rest);
    }) as typeof actual.readdir,
    open: ((path: Parameters<typeof actual.open>[0], ...rest: unknown[]) => {
      nativeDirectoryReads.opens.push(String(path));
      return (actual.open as (...args: unknown[]) => unknown)(path, ...rest);
    }) as typeof actual.open,
  };
});
vi.mock('node:fs', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return { ...actual, createReadStream: vi.fn(actual.createReadStream) };
});

const roots: string[] = [];
afterEach(async () => { vi.restoreAllMocks(); await Promise.all(roots.splice(0).map(path => rm(path, { recursive: true, force: true }))); });
function value<T>(result: AgentExternalSessionsResult<T>): T {
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error(result.code);
  return result.value;
}
async function fixture(options: { flat?: boolean; body?: string } = {}) {
  const homeDir = await mkdtemp(join(tmpdir(), 'happier-cursor-reader-')); roots.push(homeDir);
  const native = await writeCursorNativeFixture(homeDir, options);
  // Unused process/API boundaries fail closed; the native reader is file-only.
  const request: AgentExternalSessionsListCandidatesRequest = {
    source: { kind: 'cursorHome', homeDir }, signal: new AbortController().signal,
    maxItems: 10, maxSerializedBytes: 1024 * 1024,
    exec: { run: async () => { throw new Error('No process read'); } } as AgentExternalSessionsListCandidatesRequest['exec'],
    managedEndpointRead: async () => { throw new Error('No API read'); },
    ripgrep: { run: async () => ({ exitCode: 0, stdout: native.transcriptPath + '\0', stderr: '' }) },
  };
  return { ...native, homeDir, request };
}

describe('Cursor Cloud inventory', () => {
  it.each([401, 403])('preserves the Cloud API authorization refusal (%s)', async status => {
    const request: AgentExternalSessionsListCandidatesRequest = {
      exec: { run: async () => { throw new Error('Cloud reads only the vendor HTTP boundary'); } } as AgentExternalSessionsListCandidatesRequest['exec'],
      ripgrep: { run: async () => { throw new Error('Cloud reads only the vendor HTTP boundary'); } },
      source: { kind: 'cursorCloud', accountId: 'selected-profile' },
      signal: new AbortController().signal,
      maxItems: 10,
      maxSerializedBytes: 16_384,
      managedEndpointRead: async () => {
        const response = new Response('private vendor refusal detail', { status });
        return {
          ok: response.ok, status: response.status, statusText: response.statusText,
          headers: Object.fromEntries(response.headers), body: response.body,
        };
      },
    };
    await expect(contribution.listCandidates(request)).resolves.toEqual({ ok: false, code: 'not_authorized' });
  });

  it('continues Cursor Cloud metadata search without returning a nonmatching vendor page', async () => {
    const createdAt = '2026-12-09T10:00:00.000Z';
    const request: AgentExternalSessionsListCandidatesRequest = {
      exec: { run: async () => { throw new Error('Cloud reads only the vendor HTTP boundary'); } } as AgentExternalSessionsListCandidatesRequest['exec'],
      ripgrep: { run: async () => { throw new Error('Cloud reads only the vendor HTTP boundary'); } },
      source: { kind: 'cursorCloud', accountId: 'selected-profile' },
      signal: new AbortController().signal,
      maxItems: 10,
      maxSerializedBytes: 16_384,
      searchTarget: 'metadata',
      searchTerm: 'ISOLATED',
      async managedEndpointRead({ pathAndQuery }) {
        const url = new URL(pathAndQuery, 'https://api.cursor.com');
        expect(url.pathname).toBe('/v1/agents');
        const candidate = { id: 'bc_first', name: 'An unrelated conversation', createdAt, updatedAt: createdAt };
        const payload = url.searchParams.get('cursor') === 'opaque-next'
          ? { items: [{ ...candidate, id: 'bc_older', name: 'Earlier isolated conversation' }] }
          : { items: [candidate], nextCursor: 'opaque-next' };
        const response = Response.json(payload);
        return {
          ok: response.ok, status: response.status, statusText: response.statusText,
          headers: Object.fromEntries(response.headers), body: response.body,
        };
      },
    };
    const first = value(await contribution.listCandidates(request));
    expect(first).toMatchObject({ candidates: [], nextCursor: 'opaque-next', searchIncomplete: true });
    const following = value(await contribution.listCandidates({ ...request, cursor: first.nextCursor ?? undefined }));
    expect(following.candidates.map(item => item.remoteSessionId)).toEqual(['bc_older']);
    expect(following.nextCursor).toBeNull();
  });
});

describe('Cursor native role/content dialect', () => {

  it.each(['page', 'follow'] as const)('keeps the scanner malformed UTF-8 diagnostic in %s', async operation => {
    const f = await fixture();
    const request = { ...f.request, remoteSessionId: CURSOR_FIXTURE_ID };
    const initial = value(await contribution.pageTranscript({ ...request, direction: 'older' }));
    if (!initial.tailCursor) throw new Error('Expected the original tail');
    await appendFile(f.transcriptPath, Buffer.from([0xc3, 0x28, 0x0a]));
    const result = operation === 'page' ? await contribution.pageTranscript({ ...request, direction: 'older' })
      : await contribution.readAfterTranscript({ ...request, cursor: initial.tailCursor });
    expect(result).toMatchObject({ ok: true, value: {
      diagnostics: [{ code: 'malformed_source_utf8', severity: 'required', count: 1, positions: [expect.any(Number)] }],
    } });
    if (operation === 'page') expect(result).not.toMatchObject({ value: { truncated: true } });
  });

  it.each([false, true])('finds full decoded bodies and joins v1 metadata (flat=%s)', async flat => {
    const body = 'x'.repeat(5000) + 'needle "escaped"\n東京 café';
    const f = await fixture({ flat, body });
    const page = value(await contribution.listCandidates({ ...f.request, searchTarget: 'content', searchTerm: 'needle "escaped"\n東京' }));
    expect(page.candidates).toHaveLength(1);
    expect(page.candidates[0]).toMatchObject({ remoteSessionId: CURSOR_FIXTURE_ID, title: 'Ordinary title', cwd: '/repo',
      match: { sourceItemId: expect.any(String), messageIndex: 1, snippet: expect.stringContaining('東京') } });
    const transcript = value(await contribution.pageTranscript({ ...f.request, remoteSessionId: CURSOR_FIXTURE_ID, direction: 'older' }));
    expect(transcript.items.some(item => item.id === page.candidates[0]!.match!.sourceItemId)).toBe(true);
    expect(transcript.items).toContainEqual(expect.objectContaining({ raw: { role: 'agent', content: {
      type: 'acp', agentId: 'cursor', data: { type: 'message', message: body },
    } } }));
  });
  it('finds a content query spanning two decoded blocks after a native miss', async () => {
    const f = await fixture();
    const query = 'first block\nsecond block';
    await appendFile(f.transcriptPath, JSON.stringify({ role: 'assistant', message: { content: [
      { type: 'text', text: 'first block' }, { type: 'text', text: 'second block' },
    ] } }) + '\n');
    const page = value(await contribution.listCandidates({ ...f.request, searchTarget: 'content', searchTerm: query,
      ripgrep: { run: async () => ({ exitCode: 1, stdout: '', stderr: '' }) },
    }));
    expect(page).toMatchObject({ candidates: [{ remoteSessionId: CURSOR_FIXTURE_ID,
      match: { snippet: expect.stringContaining(query) } }], contentCoverage: 'complete' });
  });

  it('does not match tool metadata and reports unknown versions/shapes as partial', async () => {
    const f = await fixture();
    await appendFile(f.transcriptPath, JSON.stringify({ role: 'assistant', message: { content: [{ type: 'tool_use', name: 'secret-tool-needle', input: { text: 'metadata-only' } }] } }) + '\n');
    const page = value(await contribution.listCandidates({ ...f.request, searchTarget: 'content', searchTerm: 'secret-tool-needle' }));
    expect(page.candidates).toEqual([]); expect(page.contentCoverage).toBe('partial');
    await writeFile(f.metadataPath, JSON.stringify({ schemaVersion: 99, cwd: '/repo' }));
    const unknown = value(await contribution.listCandidates({ ...f.request, searchTarget: 'content', searchTerm: 'absent' }));
    expect(unknown.contentCoverage).toBe('partial');
  });
  it.each(['SQLite', 'unsupported metadata', 'all readable'] as const)(
    'preserves terminal search coverage after pagination with %s',
    async (kind) => {
      const f = await fixture({ flat: true, body: 'matching phrase' });
      const homeDir = String(f.request.source.homeDir);
      const transcriptDir = join(homeDir, 'projects', 'repo', 'agent-transcripts');
      const lastPath = join(transcriptDir, 'z-final.jsonl');
      await writeFile(lastPath, cursorFixtureRow('assistant', 'matching phrase'));
      if (kind === 'SQLite') {
        await writeCursorCliStore(join(homeDir, 'acp-sessions', 'sqlite'), { id: 'sqlite' });
      } else if (kind === 'unsupported metadata') {
        const badId = 'a-skipped';
        const badMetadataDir = join(homeDir, 'chats', 'workspace-hash', badId);
        await mkdir(badMetadataDir);
        await writeFile(join(badMetadataDir, 'meta.json'), JSON.stringify({ schemaVersion: 99 }));
        await writeFile(join(transcriptDir, badId + '.jsonl'), cursorFixtureRow('assistant', 'matching phrase'));
      }
      const request = { ...f.request, maxItems: 1, searchTarget: 'content' as const, searchTerm: 'matching phrase',
        ripgrep: { run: async (_request: unknown) => ({ exitCode: 0, stdout: [f.transcriptPath, lastPath, ''].join('\0'), stderr: '' }) } };
      const first = value(await contribution.listCandidates(request));
      expect(first.candidates.map(row => row.remoteSessionId)).toEqual([CURSOR_FIXTURE_ID]);
      expect(first.nextCursor).toEqual(expect.any(String));
      const last = value(await contribution.listCandidates({ ...request, cursor: first.nextCursor! }));
      expect(last.candidates.map(row => row.remoteSessionId)).toEqual(['z-final']);
      expect(last.nextCursor).toBeNull();
      expect(last.contentCoverage).toBe(kind === 'all readable' ? 'complete' : 'partial');
      expect(last.searchIncomplete).toBe(kind === 'all readable' ? undefined : true);
    },
  );

  it('pages with stable locators, appends and rejects a grown prefix rewrite', async () => {
    const f = await fixture();
    const first = value(await contribution.pageTranscript({ ...f.request, remoteSessionId: CURSOR_FIXTURE_ID, direction: 'older', maxItems: 1 }));
    expect(first.nextCursor).toEqual(expect.any(String)); expect(first.tailCursor).toEqual(expect.any(String));
    const older = value(await contribution.pageTranscript({ ...f.request, remoteSessionId: CURSOR_FIXTURE_ID, direction: 'older', maxItems: 1, cursor: first.nextCursor! }));
    expect(older.items).toHaveLength(1); expect(older.items[0]!.id).not.toBe(first.items[0]!.id);
    await appendFile(f.transcriptPath, cursorFixtureRow('user', 'garnet appended message'));
    const after = value(await contribution.readAfterTranscript({ ...f.request, remoteSessionId: CURSOR_FIXTURE_ID, cursor: first.tailCursor! }));
    expect(after.outcome).toBe('advanced'); expect(JSON.stringify(after)).toContain('garnet');
    await writeFile(f.transcriptPath, cursorFixtureRow('user', 'replacement '.repeat(100)));
    expect(value(await contribution.readAfterTranscript({ ...f.request, remoteSessionId: CURSOR_FIXTURE_ID, cursor: first.tailCursor! }))).toMatchObject({ outcome: 'source_replaced' });
  });
  it('yields a source/query-bound continuation at the caller deadline and resumes', async () => {
    const f = await fixture();
    const first = value(await contribution.listCandidates({ ...f.request, searchTarget: 'content', searchTerm: 'café', scanDeadlineAtMs: Date.now() - 1 }));
    expect(first).toMatchObject({ contentCoverage: 'partial', nextCursor: expect.any(String) });
    const next = value(await contribution.listCandidates({ ...f.request, searchTarget: 'content', searchTerm: 'café', cursor: first.nextCursor! }));
    expect(next.candidates).toHaveLength(1); expect(next.nextCursor).toBeNull();
    expect(await contribution.listCandidates({ ...f.request, searchTarget: 'content', searchTerm: 'changed', cursor: first.nextCursor! })).toMatchObject({ ok: false, code: 'invalid_request' });
  });
  it('keeps SQLite conversations out of the local history Trash paths alongside file transcripts', async () => {
    const f = await fixture();
    await writeCursorCliStore(join(f.homeDir, 'acp-sessions', 'sqlite'), { id: 'sqlite' });
    const logs = value(await contribution.localHistory!.describeLogs({
      ...f.request,
      candidates: [
        { remoteSessionId: CURSOR_FIXTURE_ID },
        { remoteSessionId: 'sqlite', linkData: { cursorSource: 'cli' } },
      ],
    })).logs;
    expect(logs).toEqual([
      expect.objectContaining({ exists: true, paths: expect.arrayContaining([f.transcriptPath]) }),
      expect.objectContaining({ exists: true, paths: null, sizeBytes: expect.any(Number) }),
    ]);
  });

  it('observes transcript plus metadata and honours lightweight source admission', async () => {
    const f = await fixture();
    const source = value(await contribution.resolveSource(f.request));
    expect(source.accountingSource?.watchFileChanges?.files).toEqual(expect.arrayContaining([
      f.transcriptPath, f.metadataPath,
    ]));
    expect(value(await contribution.resolveSource({ ...f.request, includeAccountingSource: false })).accountingSource).toBeUndefined();
    await writeFile(f.metadataPath, JSON.stringify({ schemaVersion: 1, title: 'Renamed', cwd: '/different', createdAtMs: 1, updatedAtMs: Date.now() }));
    expect(value(await contribution.listCandidates(f.request)).candidates[0]).toMatchObject({ title: 'Renamed', cwd: '/different' });
  });
  it('keeps in-file progress under repeated short budgets and preserves partial coverage', async () => {
    const f = await fixture();
    await writeFile(f.transcriptPath, JSON.stringify({ role: 'assistant', content: [{ type: 'future_block', data: 'ignored' }] }) + '\n'
      + Array.from({ length: 12 }, (_, i) => cursorFixtureRow('user', i === 11 ? 'latebudgetneedle' : 'ordinary text')).join(''));
    let tick = 0;
    vi.spyOn(Date, 'now').mockImplementation(() => ++tick);
    let cursor: string | undefined;
    const seen = new Set<string>();
    let found = false;
    for (let turn = 0; turn < 20; turn++) {
      const result = value(await contribution.listCandidates({ ...f.request, cursor, searchTarget: 'content', searchTerm: 'latebudgetneedle', scanDeadlineAtMs: tick + 5 }));
      if (result.candidates.length) { expect(result.contentCoverage).toBe('partial'); found = true; break; }
      expect(result.nextCursor).toEqual(expect.any(String));
      expect(seen.has(result.nextCursor!)).toBe(false);
      seen.add(result.nextCursor!); cursor = result.nextCursor!;
    }
    expect(found).toBe(true);
  });
  it('retains a torn tail frontier until completion and enforces the caller byte budget', async () => {
    const f = await fixture();
    const original = await readFile(f.transcriptPath, 'utf8');
    await appendFile(f.transcriptPath, '{"role":"user","content":');
    const torn = value(await contribution.pageTranscript({ ...f.request, remoteSessionId: CURSOR_FIXTURE_ID, direction: 'older' }));
    expect(torn.diagnostics).toEqual(expect.arrayContaining([expect.objectContaining({ severity: 'required' })]));
    expect(value(await contribution.readAfterTranscript({ ...f.request, remoteSessionId: CURSOR_FIXTURE_ID, cursor: torn.tailCursor! }))).toMatchObject({ outcome: 'already_current' });
    await appendFile(f.transcriptPath, '"finishedtailneedle"}\n');
    expect(value(await contribution.readAfterTranscript({ ...f.request, remoteSessionId: CURSOR_FIXTURE_ID, cursor: torn.tailCursor! }))).toMatchObject({ outcome: 'advanced', items: [expect.any(Object)] });
    await writeFile(f.transcriptPath, original + cursorFixtureRow('user', 'verylarge '.repeat(10000)));
    const bounded = await contribution.pageTranscript({ ...f.request, remoteSessionId: CURSOR_FIXTURE_ID, direction: 'older', maxSerializedBytes: 4096 });
    expect(bounded).toMatchObject({ ok: false, code: 'agent_error' });
    expect(Buffer.byteLength(JSON.stringify(bounded))).toBeLessThan(4096);
  });
  it('verifies an appended transcript boundary without full-file streaming or directory walks per readAfter', async () => {
    const f = await fixture();
    const first = value(await contribution.pageTranscript({ ...f.request, remoteSessionId: CURSOR_FIXTURE_ID, direction: 'older' }));
    await appendFile(f.transcriptPath, cursorFixtureRow('user', 'garnet appended message'));
    const streams = vi.mocked(nativeFs.createReadStream);
    streams.mockClear();
    const projectsDir = join(f.homeDir, 'projects');
    nativeDirectoryReads.paths.length = 0;
    nativeDirectoryReads.opens.length = 0;
    const after = value(await contribution.readAfterTranscript({ ...f.request, remoteSessionId: CURSOR_FIXTURE_ID, cursor: first.tailCursor! }));
    expect(after.outcome).toBe('advanced');
    // Bounded FileHandle boundary checks replace full-file createReadStream, and cursor-embedded paths skip store walks.
    expect(streams.mock.calls.filter(([path]) => String(path) === f.transcriptPath)).toHaveLength(0);
    expect(nativeDirectoryReads.opens.filter((path) => path === f.transcriptPath).length).toBeLessThanOrEqual(3);
    expect(nativeDirectoryReads.paths.filter((path) => path === projectsDir)).toHaveLength(0);
  });
  it('does not reopen unchanged transcript bodies for a tail observation', async () => {
    const f = await fixture();
    const page = value(await contribution.pageTranscript({ ...f.request, remoteSessionId: CURSOR_FIXTURE_ID, direction: 'older' }));
    // Real OS read boundary: an unchanged tail must settle from its file
    // identity and high-resolution modification witness alone.
    nativeDirectoryReads.opens.length = 0;
    vi.mocked(nativeFs.createReadStream).mockImplementation(() => { throw new Error('Unexpected full transcript reread'); });
    expect(value(await contribution.readAfterTranscript({ ...f.request, remoteSessionId: CURSOR_FIXTURE_ID, cursor: page.tailCursor! }))).toMatchObject({ outcome: 'already_current' });
    expect(nativeDirectoryReads.opens.filter((path) => path === f.transcriptPath)).toHaveLength(0);
  });
  it('retires an absent session only when its native source remains available', async () => {
    const f = await fixture();
    const page = value(await contribution.pageTranscript({ ...f.request, remoteSessionId: CURSOR_FIXTURE_ID, direction: 'older' }));
    const request = { ...f.request, remoteSessionId: CURSOR_FIXTURE_ID, cursor: page.tailCursor! };
    await rm(f.transcriptPath);
    expect(value(await contribution.readAfterTranscript(request))).toMatchObject({ outcome: 'source_unavailable' });
    await rm(f.homeDir, { recursive: true });
    expect(await contribution.readAfterTranscript(request)).toMatchObject({ ok: false, code: 'agent_unavailable' });
  });
});
