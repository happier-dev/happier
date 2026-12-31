import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { sealWorkflowInvocationFilmStoredEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1 } from '@happier-dev/protocol/workflows/workflowStoredContentV1';
import type { WorkflowInvocationFilmV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { sealResourceBinaryBytes } from '@/api/encryption/resourceBinaryContent';
import { getRandomBytes } from '@/api/encryption';
import { logger } from '@/ui/logger';
import type { RunBrowserFilm } from '../browser/recording/routes';
import type { WorkflowRunStorageClient } from './workflowRunStorageClient';

type RunCrypto = Readonly<{ mode: 'plain' }> | Readonly<{ mode: 'e2ee'; runDataKey: Uint8Array }>;

export async function publishWorkflowTestFilm(input: Readonly<{
  accountId: string;
  runId: string;
  invocationId: string;
  parentAttempt: number;
  crypto: RunCrypto;
  writeFilm: WorkflowRunStorageClient['writeFilm'];
  keep: boolean;
  capture: Promise<RunBrowserFilm>;
}>): Promise<void> {
  const { accountId, runId, invocationId, parentAttempt, crypto } = input;
  const target = { runId, invocationId };
  const binding = { v: 1, purpose: 'invocation_film', accountId, runId, recordId: invocationId } as const;
  const seal = crypto.mode === 'e2ee' ? { ...crypto, randomBytes: getRandomBytes } : crypto;
  const serialized = (film: WorkflowInvocationFilmV1) => serializeWorkflowStoredContentEnvelopeV1(
    sealWorkflowInvocationFilmStoredEnvelopeV1({ ...seal, binding, film }),
  );
  const saving = serialized({ status: 'saving' });
  const start = input.writeFilm(target, { parentAttempt, filmEnvelope: saving });
  const capture = await input.capture;
  try {
    const logPublicationFailure = (phase: string, reasonCode: string) =>
      logger.warn('[recording] Run film publication refused', { ...target, phase, reasonCode });
    const admission = await start;
    if (admission !== 'saved') {
      logPublicationFailure('saving', admission);
      return;
    }
    const finish = async (film: WorkflowInvocationFilmV1) => {
      const result = await input.writeFilm(target, { parentAttempt, previousEnvelope: saving, filmEnvelope: serialized(film) });
      if (result !== 'saved') logPublicationFailure(film.status, result);
    };
    if (!input.keep) {
      await finish({ status: 'dropped', reason: 'passed' });
      return;
    }
    if (capture.kind === 'unavailable') {
      await finish({ status: 'not_kept', reason: capture.reason });
      return;
    }
    let uploadResult: Awaited<ReturnType<WorkflowRunStorageClient['writeFilm']>>;
    try {
      const bytes = await readFile(capture.path);
      const stored = await sealResourceBinaryBytes({ mode: crypto.mode, dataKey: crypto.mode === 'e2ee' ? crypto.runDataKey : null }, bytes);
      const download = { blobId: randomUUID(), mime: capture.mime,
        sizeBytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
      const filmEnvelope = serialized({ status: 'kept', chapters: [...capture.chapters], download });
      uploadResult = await input.writeFilm(target, {
        parentAttempt, previousEnvelope: saving, filmEnvelope,
        file: { id: download.blobId, t: crypto.mode === 'plain' ? 'plain' : 'encrypted', storedSizeBytes: stored.byteLength },
      }, stored);
    } catch {
      uploadResult = 'storage_unavailable';
    }
    if (uploadResult !== 'saved') {
      logPublicationFailure('upload', uploadResult);
      await finish({ status: 'not_kept', reason: uploadResult === 'quota_exceeded' ? uploadResult : 'storage_unavailable' });
    }
  } finally {
    if (capture.kind === 'captured') {
      await capture.discard().catch(() => logger.warn('[workflows] Local test film cleanup failed.'));
    }
  }
}
