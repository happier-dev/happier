import { createHash, randomUUID } from 'node:crypto';
import { addAbortListener } from 'node:events';
import { readFile } from 'node:fs/promises';
import { isRecord } from '@happier-dev/protocol/common/records';
import {
  openWorkflowInvocationFilmStoredEnvelopeV1,
  parseWorkflowStoredContentEnvelopeV1,
  sealWorkflowInvocationFilmStoredEnvelopeV1,
  serializeWorkflowStoredContentEnvelopeV1,
} from '@happier-dev/protocol/workflows/workflowStoredContentV1';
import type { WorkflowInvocationFilmV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { sealResourceBinaryBytes } from '@/api/encryption/resourceBinaryContent';
import { getRandomBytes } from '@/api/encryption';
import { logger } from '@/ui/logger';
import type { RunBrowserFilm } from '../browser/recording/routes';
import { readFilmStill } from '../recording/still';
import type { WorkflowRunStorageClient } from './workflowRunStorageClient';

type RunCrypto = Readonly<{ mode: 'plain' }> | Readonly<{ mode: 'e2ee'; runDataKey: Uint8Array }>;

/** What a test's film showed when the test stopped, or at its end. Without a film there is no picture. */
export async function takeWorkflowTestStill(input: Readonly<{
  capture: Promise<RunBrowserFilm>;
  failedAtMs?: number;
  signal?: AbortSignal;
}>): Promise<Buffer | undefined> {
  const settledAtMs = Date.now();
  const capture = await input.capture;
  if (capture.kind !== 'captured') return undefined;
  try {
    return await readFilmStill({ path: capture.path, atMs: (input.failedAtMs ?? settledAtMs) - capture.originMs, signal: input.signal });
  } catch {
    logger.warn('[workflows] Test picture could not be read from its film.');
    return undefined;
  }
}

/** The worker can report the lost film even if Recorder has not finished unwinding. */
async function settleWorkflowTestFilmCapture(capture: Promise<RunBrowserFilm>, signal?: AbortSignal): Promise<RunBrowserFilm> {
  if (!signal) return await capture;
  const closed = { kind: 'unavailable', reason: 'session_closed' } as const;
  const ended = Promise.withResolvers<typeof closed>();
  const onAbort = signal.aborted ? undefined : addAbortListener(signal, () => ended.resolve(closed));
  try {
    const result = signal.aborted ? closed : await Promise.race([capture, ended.promise]);
    if (result === closed) {
      void capture.then(async film => {
        if (film.kind === 'captured') await film.discard();
      }).catch(() => logger.warn('[workflows] Local test film cleanup failed.'));
    }
    return result;
  } finally {
    onAbort?.[Symbol.dispose]();
  }
}

export async function publishWorkflowTestFilm(input: Readonly<{
  accountId: string;
  runId: string;
  invocationId: string;
  parentAttempt: number;
  crypto: RunCrypto;
  writeFilm: WorkflowRunStorageClient['writeFilm'];
  executeStorage: WorkflowRunStorageClient['execute'];
  keep: boolean;
  capture: Promise<RunBrowserFilm>;
  /** Settles when nobody else reads the local film any more. */
  readStill?(capture: Promise<RunBrowserFilm>): Promise<unknown>;
  signal?: AbortSignal;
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
  const recording = settleWorkflowTestFilmCapture(input.capture, input.signal);
  const still = input.readStill?.(recording);
  const capture = await recording;
  try {
    const logPublicationFailure = (phase: string, reasonCode: string) =>
      logger.warn('[recording] Run film publication refused', { ...target, phase, reasonCode });
    const admission = await start;
    let previousEnvelope = saving;
    if (admission !== 'saved') {
      // A reclaimed Run can inherit a saving receipt from the worker that lost its claim.
      const detail = admission === 'storage_unavailable'
        ? await input.executeStorage({ operation: 'invocations.get', ...target }).catch(() => undefined)
        : undefined;
      const receipt = isRecord(detail) && isRecord(detail.invocation) ? detail.invocation.filmEnvelope : undefined;
      if (typeof receipt !== 'string') {
        logPublicationFailure('saving', admission);
        return;
      }
      const current = openWorkflowInvocationFilmStoredEnvelopeV1({
        ...crypto, binding, envelope: parseWorkflowStoredContentEnvelopeV1(receipt),
      });
      if (current.kind !== 'available' || current.content.status !== 'saving') {
        logPublicationFailure('saving', admission);
        return;
      }
      previousEnvelope = receipt;
    }
    const finish = async (film: WorkflowInvocationFilmV1) => {
      const result = await input.writeFilm(target, { parentAttempt, previousEnvelope, filmEnvelope: serialized(film) });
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
        parentAttempt, previousEnvelope, filmEnvelope,
        file: { id: download.blobId, t: crypto.mode === 'plain' ? 'plain' : 'encrypted', storedSizeBytes: stored.byteLength },
      }, stored, input.signal);
    } catch {
      uploadResult = 'storage_unavailable';
    }
    if (uploadResult !== 'saved') {
      logPublicationFailure('upload', uploadResult);
      await finish({ status: 'not_kept', reason: input.signal?.aborted ? 'session_closed' : uploadResult === 'quota_exceeded' ? uploadResult : 'storage_unavailable' });
    }
  } finally {
    if (capture.kind === 'captured') {
      await still;
      await capture.discard().catch(() => logger.warn('[workflows] Local test film cleanup failed.'));
    }
  }
}
