import { mkdir, mkdtemp, open, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { expect, it, vi } from 'vitest';
import type { AgentExternalSessionsListCandidatesRequest } from '@happier-dev/plugin-sdk/sessions/external';
import { createDroidExternalSessionsContribution } from './contribution.js';

vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return { ...actual, open: vi.fn(actual.open), readFile: vi.fn(actual.readFile) };
});

const idAt = (i: number) => `0a000000-0000-4000-8000-${String(i).padStart(12, '0')}`;

function requestFor(home: string) {
  return {
    source: { kind: 'droidFactoryDir', factoryDir: join(home, '.factory') }, signal: new AbortController().signal,
    maxItems: Number.MAX_SAFE_INTEGER, maxSerializedBytes: Number.MAX_SAFE_INTEGER, logFacts: true, includeTitles: false,
    exec: new Proxy({} as AgentExternalSessionsListCandidatesRequest['exec'], { get() { throw new Error('Storage census needs no process'); } }),
    managedEndpointRead: async () => { throw new Error('Storage census needs no endpoint'); },
    ripgrep: { run: async () => { throw new Error('Storage census needs no content search'); } },
  } satisfies AgentExternalSessionsListCandidatesRequest;
}

function readerFor(home: string) {
  return createDroidExternalSessionsContribution({ env: { HOME: home, USERPROFILE: home } });
}

async function writeSelected(_home: string, file: string) {
  await writeFile(file, JSON.stringify({ type: 'session_start', id: idAt(0), version: 2, cwd: '/repo', title: 'Selected title' }) + '\n');
}

function historyPath(home: string, id: string) {
  return join(home, '.factory', 'sessions', '-repo', id + '.jsonl');
}

it('lists 200 sessions with facts and zero log-content opens', async () => {
  const home = await mkdtemp(join(await realpath(tmpdir()), 'happier-history-'));
  try {
    const reader = readerFor(home);
    await Promise.all(Array.from({ length: 200 }, async (_, i) => {
      const file = historyPath(home, idAt(i));
      await mkdir(dirname(file), { recursive: true });
      if (i === 0) await writeSelected(home, file);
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
    vi.mocked(open).mockClear();
    vi.mocked(readFile).mockClear();
    expect(await reader.localHistory?.describeLogs({ ...request, candidates: [{ remoteSessionId: idAt(0) }] })).toMatchObject({
      ok: true, value: { logs: [{ remoteSessionId: idAt(0), exists: true, paths: [primary] }] },
    });
    expect(vi.mocked(open).mock.calls.length + vi.mocked(readFile).mock.calls.length).toBe(0);
    await rm(primary);
    expect(await reader.localHistory?.describeLogs({ ...request, candidates })).toMatchObject({
      ok: true, value: { logs: [{ remoteSessionId: idAt(0), exists: false, sizeBytes: null, paths: null }] },
    });
  } finally { vi.unstubAllEnvs(); await rm(home, { recursive: true, force: true }); }
});
