import { randomBytes } from 'node:crypto';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { encodeBase64 } from '@/api/encryption';
import { openResourceBinaryContent } from '@/api/encryption/resourceBinaryContent';
import { openWorkflowInvocationFilmStoredEnvelopeV1, parseWorkflowStoredContentEnvelopeV1, sealWorkflowInvocationFilmStoredEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1 } from '@happier-dev/protocol/workflows/workflowStoredContentV1';
import type { WorkflowRunStorageClient } from './workflowRunStorageClient';
import { createColourFilm, readPictureColour } from './workflowRunFilm.testkit';
import * as publisher from './workflowRunFilms';

const encryptedRun = { mode: 'e2ee' as const, runDataKey: new Uint8Array(32).fill(13) };

it.each(['saved', 'quota_exceeded'] as const)('publishes the retained capture as %s without exposing its E2EE bytes', async storageResult => {
  const directory = await mkdtemp(join(tmpdir(), 'happier-run-film-publisher-'));
  const path = join(directory, 'film.mp4');
  const bytes = Buffer.from('private video');
  const binding = { v: 1, purpose: 'invocation_film', accountId: 'requester', runId: 'run',
    recordId: '2a43c257-b58f-4fa9-9ff6-933c4be8035c' } as const;
  const crypto = encryptedRun;
  let reads = 0;
  const writes: Parameters<WorkflowRunStorageClient['writeFilm']>[] = [];
  try {
    await writeFile(path, bytes);
    await publisher.publishWorkflowTestFilm({
      accountId: binding.accountId, runId: binding.runId, parentAttempt: 1, crypto,
      executeStorage: async () => { reads++; },
      writeFilm: async (...args) => { writes.push(args); return args[2] ? storageResult : 'saved'; },
      invocationId: binding.recordId, keep: true,
      capture: Promise.resolve({ kind: 'captured', recordingId: 'recording', mime: 'video/mp4',
        path, originMs: 0, chapters: [], discard: () => rm(path) }),
    });
    const readFilm = (index: number) => openWorkflowInvocationFilmStoredEnvelopeV1({ ...crypto, binding,
      envelope: parseWorkflowStoredContentEnvelopeV1(writes[index][1].filmEnvelope) });
    expect(readFilm(0)).toMatchObject({ kind: 'available', content: { status: 'saving' } });
    expect(writes[1][1].previousEnvelope).toBe(writes[0][1].filmEnvelope);
    expect(writes[1][1].file).toMatchObject({ t: 'encrypted' });
    const film = readFilm(1);
    expect(film).toMatchObject({ kind: 'available', content: { status: 'kept' } });
    if (film.kind !== 'available' || film.content.status !== 'kept' || !writes[1][2]) throw new Error('Film missing');
    expect(Buffer.from(writes[1][2])).not.toEqual(bytes);
    expect(Buffer.from(await openResourceBinaryContent({ mode: 'e2ee', dataKey: crypto.runDataKey }, film.content.download,
      { t: 'encrypted', c: encodeBase64(writes[1][2]) }))).toEqual(bytes);
    if (storageResult === 'quota_exceeded') {
      expect(readFilm(2)).toMatchObject({ kind: 'available', content: { status: 'not_kept', reason: 'quota_exceeded' } });
      expect(writes[2][2]).toBeUndefined();
    } else expect(writes).toHaveLength(2);
    expect(reads).toBe(0);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

it('publishes dropped/passed when the recorder discarded the test capture', async () => {
  const binding = { v: 1, purpose: 'invocation_film', accountId: 'requester', runId: 'run',
    recordId: '2a43c257-b58f-4fa9-9ff6-933c4be8035c' } as const;
  const crypto = { mode: 'plain' } as const;
  const writes: Parameters<WorkflowRunStorageClient['writeFilm']>[] = [];
  await publisher.publishWorkflowTestFilm({
    accountId: binding.accountId, runId: binding.runId, invocationId: binding.recordId, parentAttempt: 1, crypto,
    executeStorage: async () => { throw new Error('Film storage should accept the initial receipt'); },
    writeFilm: async (...args) => { writes.push(args); return 'saved'; },
    keep: false,
    capture: Promise.resolve({ kind: 'unavailable', reason: 'capture_unavailable' }),
  });
  const [, [, dropped, bytes]] = writes;
  expect(dropped.previousEnvelope).toBe(writes[0][1].filmEnvelope);
  expect(openWorkflowInvocationFilmStoredEnvelopeV1({ ...crypto, binding,
    envelope: parseWorkflowStoredContentEnvelopeV1(dropped.filmEnvelope) }))
    .toMatchObject({ kind: 'available', content: { status: 'dropped', reason: 'passed' } });
  expect(bytes).toBeUndefined();
});

it('takes the picture of the moment a test failed, and of its end when it passed', async ({ skip }) => {
  const directory = await mkdtemp(join(tmpdir(), 'happier-run-still-'));
  try {
    const path = join(directory, 'film.mp4');
    if (!await createColourFilm(path)) return skip(true, 'installed ffmpeg-static payload unavailable');
    const still = async (failedAtMs?: number) => {
      const picture = await publisher.takeWorkflowTestStill({ failedAtMs,
        capture: Promise.resolve({ kind: 'captured', recordingId: 'recording', mime: 'video/mp4', path, originMs: 1_000,
          chapters: [], discard: async () => {} }) });
      return picture && await readPictureColour(picture);
    };
    // 3.99 s lies just before a keyframe, where a seek alone finds nothing.
    for (const [offset, colour] of [[-50, 'red'], [0, 'red'], [1_990, 'red'], [2_010, 'green'], [3_990, 'green'], [5_000, 'blue'], [60_000, 'blue']] as const) {
      expect(await still(1_000 + offset), String(offset)).toBe(colour);
    }
    expect(await still()).toBe('blue');
    expect(await readdir(directory)).toEqual(['film.mp4']);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

it('has no picture without a film', async () => {
  expect(await publisher.takeWorkflowTestStill({ capture: Promise.resolve({ kind: 'unavailable', reason: 'capture_unavailable' }) })).toBeUndefined();
});

it('keeps the local film until its picture is taken', async () => {
  const still = Promise.withResolvers<void>();
  const stored = Promise.withResolvers<void>();
  let discarded = false;
  const publication = publisher.publishWorkflowTestFilm({
    accountId: 'requester', runId: 'run', invocationId: '2a43c257-b58f-4fa9-9ff6-933c4be8035c', parentAttempt: 1, crypto: { mode: 'plain' },
    writeFilm: async (_target, upload) => { if (upload.previousEnvelope) stored.resolve(); return 'saved'; }, keep: true, readStill: () => still.promise, executeStorage: async () => undefined,
    capture: Promise.resolve({ kind: 'captured', recordingId: 'recording', mime: 'video/mp4', path: '/missing/film.mp4', originMs: 0,
      chapters: [], discard: async () => { discarded = true; } }),
  });
  await stored.promise;
  await new Promise(resolve => setImmediate(resolve));
  expect(discarded).toBe(false);
  still.resolve();
  await publication;
  expect(discarded).toBe(true);
});

it.each([
  { status: 'saving' },
  { status: 'not_kept', reason: 'quota_exceeded' },
] as const)('settles a reclaimed film when its receipt is $status', async predecessor => {
  const binding = { v: 1, purpose: 'invocation_film', accountId: 'requester', runId: 'reclaimed-run',
    recordId: '2a43c257-b58f-4fa9-9ff6-933c4be8035c' } as const;
  const crypto = encryptedRun;
  const before = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowInvocationFilmStoredEnvelopeV1({
    ...crypto, binding, randomBytes, film: predecessor,
  }));
  let stored = before;
  let reads = 0;
  await publisher.publishWorkflowTestFilm({
    accountId: binding.accountId, runId: binding.runId, invocationId: binding.recordId, parentAttempt: 2, crypto,
    executeStorage: async operation => {
      expect(operation).toEqual({ operation: 'invocations.get', runId: binding.runId, invocationId: binding.recordId });
      reads++;
      return { invocation: { filmEnvelope: stored } };
    },
    writeFilm: async (_target, upload) => {
      if (upload.parentAttempt !== 2 || (stored !== upload.filmEnvelope && stored !== upload.previousEnvelope)) {
        return 'storage_unavailable';
      }
      stored = upload.filmEnvelope;
      return 'saved';
    },
    keep: true,
    capture: Promise.resolve({ kind: 'unavailable', reason: 'capture_unavailable' }),
  });
  const result = openWorkflowInvocationFilmStoredEnvelopeV1({ ...crypto, binding,
    envelope: parseWorkflowStoredContentEnvelopeV1(stored) });
  expect(result).toMatchObject({ kind: 'available', content: predecessor.status === 'saving'
    ? { status: 'not_kept', reason: 'capture_unavailable' }
    : predecessor });
  if (predecessor.status !== 'saving') expect(stored).toBe(before);
  expect(reads).toBe(1);
});
it('records a missing film when the worker ends before its encoder finishes', async () => {
  const worker = new AbortController();
  const encode = Promise.withResolvers<Awaited<Parameters<typeof publisher.publishWorkflowTestFilm>[0]['capture']>>();
  const saving = Promise.withResolvers<void>();
  const discarded = Promise.withResolvers<void>();
  const binding = { v: 1, purpose: 'invocation_film', accountId: 'requester', runId: 'run',
    recordId: '2a43c257-b58f-4fa9-9ff6-933c4be8035c' } as const;
  const crypto = { mode: 'plain' } as const;
  const films: unknown[] = [];
  const publication = publisher.publishWorkflowTestFilm({
    accountId: binding.accountId, runId: binding.runId, invocationId: binding.recordId, parentAttempt: 1,
    crypto, keep: true, capture: encode.promise, signal: worker.signal,
    executeStorage: async () => undefined,
    writeFilm: async (_target, upload, bytes) => {
      expect(bytes).toBeUndefined();
      films.push(openWorkflowInvocationFilmStoredEnvelopeV1({ ...crypto, binding,
        envelope: parseWorkflowStoredContentEnvelopeV1(upload.filmEnvelope) }));
      saving.resolve();
      return 'saved';
    },
  });
  try {
    await saving.promise;
    worker.abort();
    await vi.waitFor(() => expect(films).toMatchObject([
      { kind: 'available', content: { status: 'saving' } },
      { kind: 'available', content: { status: 'not_kept', reason: 'session_closed' } },
    ]));
  } finally {
    encode.resolve({ kind: 'captured', recordingId: 'recording', mime: 'video/mp4',
      path: '/late/film.mp4', originMs: 0, chapters: [], discard: async () => discarded.resolve() });
    await publication;
    await discarded.promise;
  }
});
