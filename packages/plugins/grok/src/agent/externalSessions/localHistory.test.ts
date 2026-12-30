import { mkdir, mkdtemp, open, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { expect, it, vi } from 'vitest';
import type { AgentExternalSessionsListCandidatesRequest } from '@happier-dev/plugin-sdk/sessions/external';
import { DatabaseSync } from 'node:sqlite';
import { openSqliteDatabaseSync } from '@happier-dev/plugin-sdk/fs';
import native from './__fixtures__/grok-build-2.0.15.json';
import { createGrokExternalSessionsContribution } from './contribution.js';

vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return { ...actual, open: vi.fn(actual.open), readFile: vi.fn(actual.readFile) };
});

vi.mock('@happier-dev/plugin-sdk/fs', async importOriginal => {
  const actual = await importOriginal<typeof import('@happier-dev/plugin-sdk/fs')>();
  return { ...actual, openSqliteDatabaseSync: vi.fn(actual.openSqliteDatabaseSync) };
});

const idAt = (i: number) => `0a000000-0000-4000-8000-${String(i).padStart(12, '0')}`;

function requestFor(_home: string) {
  return {
    source: { kind: 'grokHome' }, signal: new AbortController().signal,
    maxItems: Number.MAX_SAFE_INTEGER, maxSerializedBytes: Number.MAX_SAFE_INTEGER, logFacts: true, includeTitles: false,
    exec: new Proxy({} as AgentExternalSessionsListCandidatesRequest['exec'], { get() { throw new Error('Storage census needs no process'); } }),
    managedEndpointRead: async () => { throw new Error('Storage census needs no endpoint'); },
    ripgrep: { run: async () => { throw new Error('Storage census needs no content search'); } },
  } satisfies AgentExternalSessionsListCandidatesRequest;
}

function readerFor(home: string) {
  return createGrokExternalSessionsContribution(() => ({ GROK_HOME: home }));
}

async function writeSelected(_home: string, file: string) {
  await writeFile(file, '[]');
  await writeFile(join(dirname(file), 'summary.json'), JSON.stringify({
    info: { id: idAt(0), cwd: '/repo', workspace_label: 'Workspace' },
    generated_title: 'Selected title',
    title_is_manual: true,
    extra_metadata: { label: 'Selected session' },
  }));
}

function historyPath(home: string, id: string) {
  return join(home, 'sessions', 'repo', id, 'chat_history.jsonl');
}

it('lists 200 sessions with facts and zero log-content opens', async () => {
  const home = await mkdtemp(join(await realpath(tmpdir()), 'happier-history-'));
  try {
    const reader = readerFor(home);
    await Promise.all(Array.from({ length: 199 }, async (_, i) => {
      const file = historyPath(home, idAt(i));
      await mkdir(dirname(file), { recursive: true });
      if (i === 0) await writeSelected(home, file);
      else await writeFile(file, 'unrecognized content');
    }));
    const modernId = native.first.meta.sessionId;
    const modernDir = join(home, 'agent-host', 'sessions', modernId);
    const databasePath = join(modernDir, 'session.sqlite');
    const walPath = databasePath + '-wal';
    await mkdir(modernDir, { recursive: true });
    const database = new DatabaseSync(databasePath);
    let wal: Buffer;
    try {
      database.exec('PRAGMA journal_mode = WAL; CREATE TABLE cursorDiskKV (key TEXT UNIQUE, value BLOB)');
      wal = await readFile(walPath);
    } finally { database.close(); }
    // A native session can have pending SQLite writes when the census runs.
    await writeFile(walPath, wal);
    await writeFile(join(modernDir, 'meta.json'), JSON.stringify({ ...native.first.meta, title: 'Modern title' }));
    vi.mocked(openSqliteDatabaseSync).mockClear();
    vi.mocked(open).mockClear();
    vi.mocked(readFile).mockClear();
    const listed = await reader.listCandidates(requestFor(home));
    expect(vi.mocked(open).mock.calls.length + vi.mocked(readFile).mock.calls.length).toBe(0);
    expect(openSqliteDatabaseSync).not.toHaveBeenCalled();
    expect(listed).toMatchObject({ ok: true, value: { nextCursor: null } });
    if (!listed.ok) throw new Error(listed.code);
    expect(listed.value.searchIncomplete).toBeFalsy();
    expect(listed.value.candidates).toHaveLength(200);
    const primary = historyPath(home, idAt(0));
    expect(listed.value.candidates.find(row => row.remoteSessionId === idAt(0))).toMatchObject({
      updatedAtMs: expect.any(Number), logFacts: { sizeBytes: (await stat(primary)).size, primaryPath: primary },
    });
    expect(listed.value.candidates.every(row => row.title === undefined)).toBe(true);
    const selected = listed.value.candidates.find(row => row.remoteSessionId === idAt(0))!;
    const ordinary = { remoteSessionId: idAt(1), updatedAtMs: 1, title: 'Browse title' };
    expect(await reader.hydrateCandidates?.({ ...requestFor(home), candidates: [selected, ordinary] })).toMatchObject({
      ok: true, value: { candidates: [{ remoteSessionId: idAt(0), title: 'Selected title', cwd: '/repo' }, ordinary] },
    });
    const modern = listed.value.candidates.find(row => row.remoteSessionId === modernId)!;
    expect(modern).toMatchObject({ logFacts: {
      primaryPath: databasePath, sizeBytes: (await stat(databasePath)).size + wal.byteLength,
      segments: [{ path: databasePath, sizeBytes: (await stat(databasePath)).size }, { path: walPath, sizeBytes: wal.byteLength }],
    } });
    expect(await reader.hydrateCandidates?.({ ...requestFor(home), candidates: [modern] })).toMatchObject({
      ok: true, value: { candidates: [{ title: 'Modern title', cwd: '/fixture/grok-build' }] },
    });
    const browsed = [{ remoteSessionId: idAt(0), updatedAtMs: 1, title: 'Browse title' }];
    vi.mocked(open).mockClear();
    vi.mocked(readFile).mockClear();
    expect(await reader.hydrateCandidates?.({ ...requestFor(home), candidates: browsed }), 'an ordinary listing already read its titles').toEqual({
      ok: true, value: { candidates: browsed },
    });
    expect(vi.mocked(open).mock.calls.length + vi.mocked(readFile).mock.calls.length).toBe(0);
  } finally { vi.unstubAllEnvs(); await rm(home, { recursive: true, force: true }); }
});

it('describes a vanished log and handles a missing history folder', async () => {
  const home = await mkdtemp(join(await realpath(tmpdir()), 'happier-history-'));
  try {
    const reader = readerFor(home);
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
  } finally { vi.unstubAllEnvs(); await rm(home, { recursive: true, force: true }); }
});
