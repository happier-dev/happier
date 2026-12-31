import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { encodeBase64 } from '@/api/encryption';
import { openResourceBinaryContent } from '@/api/encryption/resourceBinaryContent';
import { openWorkflowInvocationFilmStoredEnvelopeV1, parseWorkflowStoredContentEnvelopeV1 } from '@happier-dev/protocol/workflows/workflowStoredContentV1';
import type { WorkflowRunStorageClient } from './workflowRunStorageClient';
import * as publisher from './workflowRunFilms';

it.each(['saved', 'quota_exceeded'] as const)('publishes the retained capture as %s without exposing its E2EE bytes', async storageResult => {
  const directory = await mkdtemp(join(tmpdir(), 'happier-run-film-publisher-'));
  const path = join(directory, 'film.mp4');
  const bytes = Buffer.from('private video');
  const binding = { v: 1, purpose: 'invocation_film', accountId: 'requester', runId: 'run',
    recordId: '2a43c257-b58f-4fa9-9ff6-933c4be8035c' } as const;
  const crypto = { mode: 'e2ee' as const, runDataKey: new Uint8Array(32).fill(13) };
  const writes: Parameters<WorkflowRunStorageClient['writeFilm']>[] = [];
  try {
    await writeFile(path, bytes);
    await publisher.publishWorkflowTestFilm({
      accountId: binding.accountId, runId: binding.runId, parentAttempt: 1, crypto,
      writeFilm: async (...args) => { writes.push(args); return args[2] ? storageResult : 'saved'; },
      invocationId: binding.recordId, keep: true,
      capture: Promise.resolve({ kind: 'captured', recordingId: 'recording', mime: 'video/mp4',
        path, chapters: [], discard: () => rm(path) }),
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
  } finally { await rm(directory, { recursive: true, force: true }); }
});

it('publishes dropped/passed when the recorder discarded the test capture', async () => {
  const binding = { v: 1, purpose: 'invocation_film', accountId: 'requester', runId: 'run',
    recordId: '2a43c257-b58f-4fa9-9ff6-933c4be8035c' } as const;
  const crypto = { mode: 'plain' } as const;
  const writes: Parameters<WorkflowRunStorageClient['writeFilm']>[] = [];
  await publisher.publishWorkflowTestFilm({
    accountId: binding.accountId, runId: binding.runId, invocationId: binding.recordId, parentAttempt: 1, crypto,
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
