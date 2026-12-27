import { mkdir, mkdtemp, open, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { openSqliteDatabaseSync } from '@happier-dev/plugin-sdk/fs';
import type { AgentExternalSessionsListCandidatesRequest } from '@happier-dev/plugin-sdk/sessions/external';
import { cursorExternalSessionsContribution } from './contribution.js';
import { cursorAppSampleBubbles, writeCursorAppStore } from './__fixtures__/appStore.test-support.js';
import { cursorCliSampleMessages, writeCursorCliStore } from './__fixtures__/cliStore.test-support.js';
import { writeCursorNativeFixture } from './__fixtures__/native.test-support.js';

vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return { ...actual, open: vi.fn(actual.open), readFile: vi.fn(actual.readFile) };
});

vi.mock('@happier-dev/plugin-sdk/fs', async importOriginal => {
  const actual = await importOriginal<typeof import('@happier-dev/plugin-sdk/fs')>();
  return { ...actual, openSqliteDatabaseSync: vi.fn((...args: Parameters<typeof actual.openSqliteDatabaseSync>) => {
    const db = actual.openSqliteDatabaseSync(...args);
    return { ...db, prepare: vi.fn(db.prepare) };
  }) };
});

const reader = cursorExternalSessionsContribution;
const idAt = (i: number) => `0a000000-0000-4000-8000-${String(i).padStart(12, '0')}`;

function requestFor(home: string) {
  return {
    source: { kind: 'cursorHome', homeDir: home }, signal: new AbortController().signal,
    maxItems: Number.MAX_SAFE_INTEGER, maxSerializedBytes: Number.MAX_SAFE_INTEGER, logFacts: true, includeTitles: false,
    exec: new Proxy({} as AgentExternalSessionsListCandidatesRequest['exec'], { get() { throw new Error('Storage census needs no process'); } }),
    ripgrep: { run: async () => { throw new Error('Storage census needs no content search'); } },
  } satisfies AgentExternalSessionsListCandidatesRequest;
}

function historyPath(home: string, id: string) {
  return join(join(home, 'projects', 'repo', 'agent-transcripts'), id + '.jsonl');
}

it('lists 200 sessions with facts and zero log-content opens', async () => {
  const home = await mkdtemp(join(tmpdir(), 'happier-history-'));
  try {
    await Promise.all(Array.from({ length: 198 }, async (_, i) => {
      const file = historyPath(home, idAt(i));
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, 'unrecognized content');
    }));
    const native = await writeCursorNativeFixture(home);
    const cliId = idAt(199);
    const { storePath } = await writeCursorCliStore(join(home, 'acp-sessions', cliId), {
      id: cliId, name: 'CLI title', messages: cursorCliSampleMessages(),
    });
    vi.mocked(open).mockClear();
    vi.mocked(readFile).mockClear();
    vi.mocked(openSqliteDatabaseSync).mockClear();
    const listed = await reader.listCandidates(requestFor(home));
    expect(openSqliteDatabaseSync).not.toHaveBeenCalled();
    expect(vi.mocked(open).mock.calls.length + vi.mocked(readFile).mock.calls.length).toBe(0);
    expect(listed).toMatchObject({ ok: true, value: { nextCursor: null } });
    if (!listed.ok) throw new Error(listed.code);
    expect(listed.value.searchIncomplete).toBeFalsy();
    expect(listed.value.candidates).toHaveLength(200);
    const primary = historyPath(home, idAt(0));
    expect(listed.value.candidates.find(row => row.remoteSessionId === idAt(0))).toMatchObject({
      updatedAtMs: expect.any(Number), logFacts: { sizeBytes: (await stat(primary)).size, primaryPath: primary },
    });
    expect(listed.value.candidates.every(row => row.title === undefined)).toBe(true);
    const cli = listed.value.candidates.find(row => row.remoteSessionId === cliId);
    expect(cli?.logFacts).toMatchObject({ primaryPath: storePath, sizeBytes: (await stat(storePath)).size });
    const nativeCandidate = listed.value.candidates.find(row => row.remoteSessionId === native.nativeSessionId);
    expect(await reader.hydrateCandidates?.({ ...requestFor(home), candidates: [nativeCandidate!, cli!] })).toMatchObject({
      ok: true, value: { candidates: [{ title: 'Ordinary title', cwd: '/repo' }, { title: 'CLI title' }] },
    });
    const browsed = [{ remoteSessionId: native.nativeSessionId, updatedAtMs: 1 }];
    expect(await reader.hydrateCandidates?.({ ...requestFor(home), candidates: browsed }), 'an ordinary listing already read its titles').toEqual({
      ok: true, value: { candidates: browsed },
    });
  } finally { await rm(home, { recursive: true, force: true }); }
});

it('describes a vanished log and handles a missing history folder', async () => {
  const home = await mkdtemp(join(tmpdir(), 'happier-history-'));
  try {
    const request = requestFor(home);
    expect(await reader.listCandidates(request)).toMatchObject({ ok: true, value: { candidates: [], nextCursor: null } });
    const primary = historyPath(home, idAt(0));
    await mkdir(dirname(primary), { recursive: true });
    await writeFile(primary, 'unrecognized content');
    const candidates = [{ remoteSessionId: idAt(0), paths: [primary] }];
    expect(await reader.localHistory?.describeLogs({ ...request, candidates })).toMatchObject({
      ok: true, value: { logs: [{ remoteSessionId: idAt(0), exists: true, paths: [primary] }] },
    });
    await rm(primary);
    expect(await reader.localHistory?.describeLogs({ ...request, candidates })).toMatchObject({
      ok: true, value: { logs: [{ remoteSessionId: idAt(0), exists: false, sizeBytes: null, paths: null }] },
    });
  } finally { await rm(home, { recursive: true, force: true }); }
});

it('lists 200 shared Cursor app sessions without per-session byte attribution', async () => {
  const home = await mkdtemp(join(tmpdir(), 'happier-history-'));
  try {
    const { dbPath } = await writeCursorAppStore(home, { conversations: [
      ...Array.from({ length: 200 }, (_, i) => ({ id: idAt(i), name: 'App title', bubbles: cursorAppSampleBubbles() })),
      { id: idAt(201), name: 'Empty tab' },
    ] });
    const request = { ...requestFor(home), source: { kind: 'cursorApp', dataDir: home } };
    vi.mocked(open).mockClear();
    vi.mocked(readFile).mockClear();
    vi.mocked(openSqliteDatabaseSync).mockClear();
    const listed = await reader.listCandidates(request);
    expect(vi.mocked(open).mock.calls.length + vi.mocked(readFile).mock.calls.length).toBe(0);
    expect(openSqliteDatabaseSync).toHaveBeenCalledTimes(1);
    expect(vi.mocked(openSqliteDatabaseSync).mock.results[0]!.value.prepare).toHaveBeenCalledTimes(1);
    expect(listed).toMatchObject({ ok: true, value: { nextCursor: null } });
    if (!listed.ok) throw new Error(listed.code);
    expect(listed.value.candidates).toHaveLength(200);
    expect(listed.value.candidates.every(row => row.title === undefined && row.logFacts?.sizeBytes === null)).toBe(true);
    const candidates = listed.value.candidates.slice(0, 1);
    expect(await reader.hydrateCandidates?.({ ...request, candidates })).toMatchObject({
      ok: true, value: { candidates: [{ title: 'App title', cwd: '/replaced/repo' }] },
    });
    const browsed = [{ remoteSessionId: candidates[0]!.remoteSessionId, updatedAtMs: 1 }];
    expect(await reader.hydrateCandidates?.({ ...request, candidates: browsed }), 'an ordinary listing already read its titles').toEqual({
      ok: true, value: { candidates: browsed },
    });
    const identities = candidates.map(({ remoteSessionId }) => ({ remoteSessionId }));
    expect(await reader.localHistory?.describeLogs({ ...request, candidates: identities })).toMatchObject({
      ok: true, value: { logs: [{ ...identities[0], exists: true, sizeBytes: null, paths: null }] },
    });
    await rm(dbPath);
    expect(await reader.localHistory?.describeLogs({ ...request, candidates: identities })).toMatchObject({
      ok: true, value: { logs: [{ ...identities[0], exists: false }] },
    });
    const cloud = { ...request, source: { kind: 'cursorCloud', accountId: 'test' } };
    expect(await reader.listCandidates(cloud)).toMatchObject({
      ok: true, value: { candidates: [], nextCursor: null },
    });
    const cloudCandidates = [{ remoteSessionId: idAt(0), updatedAtMs: 100, title: 'Cloud title' }];
    expect(await reader.hydrateCandidates?.({ ...cloud, candidates: cloudCandidates })).toEqual({
      ok: true, value: { candidates: cloudCandidates },
    });
  } finally { await rm(home, { recursive: true, force: true }); }
});
