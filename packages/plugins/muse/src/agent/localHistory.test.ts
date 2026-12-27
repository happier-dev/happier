import { mkdir, mkdtemp, open, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { expect, it, vi } from 'vitest';
import type { AgentExternalSessionsListCandidatesRequest } from '@happier-dev/plugin-sdk/sessions/external';
import { openSqliteDatabaseSync } from '@happier-dev/plugin-sdk/fs';
import { museExternalSessionsContribution } from './externalSessions.js';

vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return { ...actual, open: vi.fn(actual.open), readFile: vi.fn(actual.readFile) };
});

const reader = museExternalSessionsContribution;
const idAt = (i: number) => `0a000000-0000-4000-8000-${String(i).padStart(12, '0')}`;

function requestFor(home: string) {
  return {
    source: { kind: 'museNative', museHome: home }, signal: new AbortController().signal,
    maxItems: Number.MAX_SAFE_INTEGER, maxSerializedBytes: Number.MAX_SAFE_INTEGER, logFacts: true, includeTitles: false,
    exec: new Proxy({} as AgentExternalSessionsListCandidatesRequest['exec'], { get() { throw new Error('Storage census needs no process'); } }),
    ripgrep: { run: async () => { throw new Error('Storage census needs no content search'); } },
  } satisfies AgentExternalSessionsListCandidatesRequest;
}

function historyPath(home: string, id: string) {
  return join(join(home, 'sessions', '2026', '12', '27'), id + '/session.jsonl');
}

it('lists 200 sessions with facts and zero log-content opens', async () => {
  const home = await mkdtemp(join(tmpdir(), 'happier-history-'));
  try {
    await Promise.all(Array.from({ length: 200 }, async (_, i) => {
      const file = historyPath(home, idAt(i));
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, 'unrecognized content');
    }));
    vi.mocked(open).mockClear();
    vi.mocked(readFile).mockClear();
    const listed = await reader.listCandidates(requestFor(home));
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

    const selected = listed.value.candidates.find(row => row.remoteSessionId === idAt(0))!;
    const display = { ...requestFor(home), candidates: [selected] };
    expect(await reader.hydrateCandidates?.(display)).toMatchObject({ ok: true, value: { candidates: [selected] } });

    const db = openSqliteDatabaseSync(join(home, 'session-index.db'));
    try {
      // Muse 1.5.5's native index columns used for the selected row.
      db.exec(`CREATE TABLE sessions (session_id TEXT PRIMARY KEY, session_log_path TEXT,
        workspace_root TEXT, session_name TEXT, msp_title TEXT, msp_first_user_prompt TEXT, title TEXT NOT NULL)`);
      db.prepare('INSERT INTO sessions VALUES (?, ?, ?, ?, ?, ?, ?)').run(
        idAt(0), primary, '/fixture/project', 'Native title', null, null, 'First prompt',
      );
    } finally { db.close(); }
    expect(await reader.hydrateCandidates?.(display)).toMatchObject({
      ok: true, value: { candidates: [{ remoteSessionId: idAt(0), title: 'Native title', cwd: '/fixture/project' }] },
    });
    const browsed = [{ remoteSessionId: idAt(0), updatedAtMs: 1 }];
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
