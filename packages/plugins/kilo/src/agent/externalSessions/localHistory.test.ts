import { mkdtemp, open, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import type { AgentExternalSessionsListCandidatesRequest } from '@happier-dev/plugin-sdk/sessions/external';
import { openSqliteDatabaseSync } from '@happier-dev/plugin-sdk/fs';
import { createKiloExternalSessionsContribution } from './contribution.js';

vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return { ...actual, open: vi.fn(actual.open), readFile: vi.fn(actual.readFile) };
});
const sql = vi.hoisted(() => [] as string[]);
vi.mock('@happier-dev/plugin-sdk/fs', async importOriginal => {
  const actual = await importOriginal<typeof import('@happier-dev/plugin-sdk/fs')>();
  return { ...actual, openSqliteDatabaseSync: vi.fn((...args: Parameters<typeof actual.openSqliteDatabaseSync>) => {
    const db = actual.openSqliteDatabaseSync(...args);
    const prepare = db.prepare.bind(db);
    db.prepare = (query) => {
      sql.push(query);
      return prepare(query);
    };
    return db;
  }) };
});

const reader = createKiloExternalSessionsContribution({});

function requestFor(root: string) {
  return {
    source: { kind: 'kiloStorage', storageRoot: root }, signal: new AbortController().signal,
    maxItems: Number.MAX_SAFE_INTEGER, maxSerializedBytes: Number.MAX_SAFE_INTEGER, logFacts: true, includeTitles: false,
  } satisfies AgentExternalSessionsListCandidatesRequest;
}

async function seed(root: string, count: number) {
  const id = 'ses_fixture_0';
  const database = join(root, 'kilo.db');
  const db = openSqliteDatabaseSync(database);
  try {
    db.exec(await readFile(new URL('./__fixtures__/kilo-sqlite-7.8.40-initial.sql', import.meta.url), 'utf8'));
    const insert = db.prepare(`INSERT INTO session (id, project_id, parent_id, title, slug, directory, version, time_created, time_updated)
      VALUES (?, 'global', ?, 'Selected title', 'fixture', '/repo', '7.8.40', 1796806838057, 1796806843461)`);
    for (let i = 0; i < count - 1; i++) insert.run(`ses_fixture_${i}`, null);
    insert.run('ses_fixture_child', id);
  } finally { db.close(); }
  return { id, database };
}

function clearReads() {
  vi.mocked(open).mockClear();
  vi.mocked(readFile).mockClear();
  vi.mocked(openSqliteDatabaseSync).mockClear();
  sql.length = 0;
}

function expectNoFileReads() {
  expect(vi.mocked(open).mock.calls.length + vi.mocked(readFile).mock.calls.length).toBe(0);
}

it('lists facts for 200 sessions without opening transcripts and hydrates only Storage rows', async () => {
  const root = await mkdtemp(join(tmpdir(), 'happier-local-history-'));
  try {
    const fixture = await seed(root, 200);
    const request = requestFor(root);
    clearReads();
    const listed = await reader.listCandidates(request);
    expectNoFileReads();
    expect(openSqliteDatabaseSync).toHaveBeenCalledTimes(1);
    expect(sql).toHaveLength(1);
    expect(sql.filter(query => /FROM sessions?\b/i.test(query))).toHaveLength(1);
    expect(listed).toMatchObject({ ok: true, value: { nextCursor: null } });
    if (!listed.ok) throw new Error(listed.code);
    expect(listed.value.searchIncomplete).toBeFalsy();
    expect(listed.value.candidates).toHaveLength(200);
    const selected = listed.value.candidates.find(row => row.remoteSessionId === fixture.id);
    expect(selected).toMatchObject({ logFacts: { sizeBytes: null } });
    expect(selected?.logFacts?.primaryPath).toBeUndefined();
    expect(selected).toMatchObject({ title: 'Selected title', cwd: '/repo' });
    const ordinary = await reader.listCandidates({ ...request, logFacts: false, includeTitles: true, maxItems: 1 });
    if (!ordinary.ok) throw new Error(ordinary.code);
    expect(ordinary.value.candidates).toHaveLength(1);
    expect(ordinary.value.candidates[0]?.logFacts).toBeUndefined();
    clearReads();
    expect(await reader.hydrateCandidates?.({ ...request, candidates: ordinary.value.candidates })).toEqual({
      ok: true, value: { candidates: ordinary.value.candidates },
    });
    expectNoFileReads();
    expect(openSqliteDatabaseSync).not.toHaveBeenCalled();
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('handles an absent store and describes a vanished session', async () => {
  const root = await mkdtemp(join(tmpdir(), 'happier-local-history-'));
  try {
    const request = requestFor(join(root, 'missing'));
    expect(await reader.resolveSource({ ...request, localHistory: true, includeAccountingSource: false })).toMatchObject({ ok: true });
    expect(await reader.listCandidates(request)).toMatchObject({ ok: true, value: { candidates: [], nextCursor: null } });
    const fixture = await seed(root, 2);
    const description = { ...requestFor(root), candidates: [{ remoteSessionId: fixture.id, paths: undefined }] };
    expect(await reader.localHistory?.describeLogs(description)).toMatchObject({
      ok: true, value: { logs: [{ remoteSessionId: fixture.id, exists: true, sizeBytes: null, paths: null }] },
    });
    await rm(fixture.database);
    expect(await reader.localHistory?.describeLogs(description)).toMatchObject({
      ok: true, value: { logs: [{ remoteSessionId: fixture.id, exists: false, sizeBytes: null, paths: null }] },
    });
  } finally { await rm(root, { recursive: true, force: true }); }
});
