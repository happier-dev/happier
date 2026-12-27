import { mkdir, mkdtemp, open, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import type { AgentExternalSessionsListCandidatesRequest } from '@happier-dev/plugin-sdk/sessions/external';
import { createOhMyPiExternalSessionsContribution } from './contribution.js';

vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return { ...actual, open: vi.fn(actual.open), readFile: vi.fn(actual.readFile) };
});

const reader = createOhMyPiExternalSessionsContribution({ env: {} });

function requestFor(root: string) {
  return {
    source: { kind: 'ohMyPiAgentDir', agentDir: root }, signal: new AbortController().signal,
    maxItems: Number.MAX_SAFE_INTEGER, maxSerializedBytes: Number.MAX_SAFE_INTEGER, logFacts: true, includeTitles: false,
  } satisfies AgentExternalSessionsListCandidatesRequest;
}

const idAt = (i: number) => `0a000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
async function seed(root: string, count: number) {
  const dir = join(root, 'sessions', '-repo');
  await mkdir(dir, { recursive: true });
  const paths = await Promise.all(Array.from({ length: count }, async (_, i) => {
    const id = idAt(i);
    const timestamp = '2026-12-09T09:59:58.167Z';
    const path = join(dir, `2026-12-09T09-59-58-167Z_${id}.jsonl`);
    await writeFile(path, [
      { type: 'session', id, version: 3, cwd: '/repo', timestamp },
      { type: 'message', id: 'message', parentId: null, timestamp, message: { role: 'user', content: 'Selected title' } },
    ].map(row => JSON.stringify(row)).join('\n') + '\n');
    return path;
  }));
  return { id: idAt(0), primary: paths[0]! };
}

function clearReads() {
  vi.mocked(open).mockClear();
  vi.mocked(readFile).mockClear();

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

    expect(listed).toMatchObject({ ok: true, value: { nextCursor: null } });
    if (!listed.ok) throw new Error(listed.code);
    expect(listed.value.searchIncomplete).toBeFalsy();
    expect(listed.value.candidates).toHaveLength(200);
    const selected = listed.value.candidates.find(row => row.remoteSessionId === fixture.id);
    expect(selected).toMatchObject({ logFacts: { sizeBytes: (await stat(fixture.primary)).size } });
    expect(selected?.logFacts?.primaryPath).toBe(fixture.primary);
    expect(await reader.hydrateCandidates?.({ ...request, candidates: [selected!] })).toMatchObject({
      ok: true, value: { candidates: [{ remoteSessionId: fixture.id, title: 'Selected title', cwd: '/repo' }] },
    });
    const ordinary = await reader.listCandidates({ ...request, logFacts: false, includeTitles: true, maxItems: 1 });
    if (!ordinary.ok) throw new Error(ordinary.code);
    expect(ordinary.value.candidates).toHaveLength(1);
    expect(ordinary.value.candidates[0]?.logFacts).toBeUndefined();
    clearReads();
    expect(await reader.hydrateCandidates?.({ ...request, candidates: ordinary.value.candidates })).toEqual({
      ok: true, value: { candidates: ordinary.value.candidates },
    });
    expectNoFileReads();

  } finally { await rm(root, { recursive: true, force: true }); }
});

it('handles an absent store and describes a vanished session', async () => {
  const root = await mkdtemp(join(tmpdir(), 'happier-local-history-'));
  try {
    const request = requestFor(join(root, 'missing'));
    expect(await reader.resolveSource({ ...request, localHistory: true, includeAccountingSource: false })).toMatchObject({ ok: true });
    expect(await reader.listCandidates(request)).toMatchObject({ ok: true, value: { candidates: [], nextCursor: null } });
    const fixture = await seed(root, 1);
    const description = { ...requestFor(root), candidates: [{ remoteSessionId: fixture.id, paths: [fixture.primary] }] };
    expect(await reader.localHistory?.describeLogs(description)).toMatchObject({
      ok: true, value: { logs: [{ remoteSessionId: fixture.id, exists: true, sizeBytes: (await stat(fixture.primary)).size, paths: [fixture.primary] }] },
    });
    await rm(fixture.primary);
    expect(await reader.localHistory?.describeLogs(description)).toMatchObject({
      ok: true, value: { logs: [{ remoteSessionId: fixture.id, exists: false, sizeBytes: null, paths: null }] },
    });
  } finally { await rm(root, { recursive: true, force: true }); }
});
