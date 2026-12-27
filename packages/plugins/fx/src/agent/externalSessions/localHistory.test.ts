import { mkdir, mkdtemp, open, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { expect, it, vi } from 'vitest';
import type { AgentExternalSessionsListCandidatesRequest } from '@happier-dev/plugin-sdk/sessions/external';
import { createFxExternalSessionsContribution } from './contribution.js';

vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return { ...actual, open: vi.fn(actual.open), readFile: vi.fn(actual.readFile) };
});

const idAt = (i: number) => `0a000000-0000-4000-8000-${String(i).padStart(12, '0')}`;

function requestFor(_home: string) {
  return {
    source: { kind: 'fxHome' }, signal: new AbortController().signal,
    maxItems: Number.MAX_SAFE_INTEGER, maxSerializedBytes: Number.MAX_SAFE_INTEGER, logFacts: true, includeTitles: false,
    exec: new Proxy({} as AgentExternalSessionsListCandidatesRequest['exec'], { get() { throw new Error('Storage census needs no process'); } }),
    managedEndpointRead: async () => { throw new Error('Storage census needs no endpoint'); },
    ripgrep: { run: async () => { throw new Error('Storage census needs no content search'); } },
  } satisfies AgentExternalSessionsListCandidatesRequest;
}

function readerFor(home: string) {
  return createFxExternalSessionsContribution(() => ({ FX_HOME: home }));
}

async function writeSelected(_home: string, file: string) {
  await writeFile(file, 'unrecognized content');
  await writeFile(join(dirname(file), 'session.json'), JSON.stringify({ schema_version: 4, id: idAt(0), workspace_root: '/repo', created_at_ms: 1792490400000, updated_at_ms: 1792490400010, subagent_child: false, title: 'Selected title' }));
}

function historyPath(home: string, id: string) {
  return join(home, 'sessions', id, 'events.jsonl');
}

it('lists 200 sessions with facts and zero log-content opens', async () => {
  const home = await mkdtemp(join(await realpath(tmpdir()), 'happier-history-'));
  try {
    const reader = readerFor(home);
    await Promise.all(Array.from({ length: 200 }, async (_, i) => {
      const file = i === 199 ? join(home, 'sessions', 'v2', 'w59GjpYn-yqg', 'log.jsonl') : historyPath(home, idAt(i));
      await mkdir(dirname(file), { recursive: true });
      if (i === 0) await writeSelected(home, file);
      else if (i === 199) await writeFile(file, await readFile(new URL('./__fixtures__/fx-0.0.19-initial.jsonl', import.meta.url)));
      else await writeFile(file, 'unrecognized content');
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
    const ordinary = { remoteSessionId: idAt(1), updatedAtMs: 1, title: 'Browse title' };
    expect(await reader.hydrateCandidates?.({ ...requestFor(home), candidates: [selected, ordinary] })).toMatchObject({
      ok: true, value: { candidates: [{ remoteSessionId: idAt(0), title: 'Selected title', cwd: '/repo' }, ordinary] },
    });
    const journal = listed.value.candidates.find(row => row.remoteSessionId === 'w59GjpYn-yqg')!;
    const journalPath = join(home, 'sessions', 'v2', 'w59GjpYn-yqg', 'log.jsonl');
    expect(journal).toMatchObject({ logFacts: { primaryPath: journalPath, sizeBytes: (await stat(journalPath)).size } });
    expect(await reader.hydrateCandidates?.({ ...requestFor(home), candidates: [journal] })).toMatchObject({
      ok: true, value: { candidates: [{ cwd: '/native-fixture/work' }] },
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
