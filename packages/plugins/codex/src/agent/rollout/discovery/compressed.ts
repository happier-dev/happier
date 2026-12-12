import { randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream, type BigIntStats } from 'node:fs';
import { rm, stat, type FileHandle } from 'node:fs/promises';
import { join } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createZstdDecompress } from 'node:zlib';
import { createHappierTempDir } from '@happier-dev/plugin-sdk/fs';

import { awaitWithAbortSignal } from '../../runtime/core/abortSignalRace.js';
import {
  throwIfCodexExternalSessionInvocationStopped,
  type CodexExternalSessionInvocationBounds,
} from '../../surfaces/sessions/external/invocationBounds.js';
/** Metadata readers decode only their existing uncompressed probe allowance. */
export async function readCodexCompressedRolloutPrefix(
  handle: FileHandle,
  maxBytes: number,
  bounds: CodexExternalSessionInvocationBounds,
  stopByte?: number,
): Promise<Buffer> {
  const file = handle.createReadStream({ autoClose: false, signal: bounds.signal });
  const decoder = createZstdDecompress();
  file.on('error', error => decoder.destroy(error));
  file.pipe(decoder);
  const chunks: Buffer[] = [];
  let bytes = 0;
  try {
    for await (const chunk of decoder as AsyncIterable<Buffer>) {
      throwIfCodexExternalSessionInvocationStopped(bounds);
      const stopOffset = stopByte === undefined ? -1 : chunk.indexOf(stopByte);
      const length = Math.min(maxBytes - bytes, stopOffset < 0 ? chunk.length : stopOffset + 1);
      chunks.push(chunk.subarray(0, length));
      bytes += length;
      if (bytes === maxBytes || stopOffset >= 0) break;
    }
    return Buffer.concat(chunks, bytes);
  } finally {
    file.destroy();
    decoder.destroy();
  }
}

type ReadView = {
  identity: string;
  ready: Promise<string>;
  readers: number;
  retired: boolean;
  interrupted: boolean;
};

const views = new Map<string, ReadView>();
let viewDirectory: Promise<string> | undefined;

function getViewDirectory(): Promise<string> {
  viewDirectory ??= createHappierTempDir({
    purpose: 'happier-codex-rollout-read',
    lifetime: 'process',
  }).catch((error: unknown) => {
    viewDirectory = undefined;
    throw error;
  });
  return viewDirectory;
}

function reportCleanupFailure(error: unknown): void {
  const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : 'unknown';
  process.stderr.write(`Codex rollout read view cleanup failed (${code})\n`);
}

function sourceIdentity(info: BigIntStats): string {
  return `${info.dev}:${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}`;
}

async function removeView(filePath: string): Promise<void> {
  await rm(filePath, { force: true }).catch(reportCleanupFailure);
}

function releaseRetiredView(view: ReadView): void {
  if (view.retired && view.readers === 0) {
    void view.ready.then(removeView, () => {});
  }
}

async function materializeView(
  filePath: string,
  view: ReadView,
  bounds: CodexExternalSessionInvocationBounds,
): Promise<string> {
  const output = join(await getViewDirectory(), `${randomUUID()}.jsonl`);
  try {
    await pipeline(
      createReadStream(filePath),
      createZstdDecompress(),
      new Transform({
        transform(chunk: Buffer, _encoding, callback) {
          try {
            throwIfCodexExternalSessionInvocationStopped(bounds);
            callback(null, chunk);
          } catch (error) {
            view.interrupted = true;
            callback(error instanceof Error ? error : new Error('Codex rollout read stopped', { cause: error }));
          }
        },
      }),
      createWriteStream(output, { mode: 0o600, flags: 'wx' }),
      { signal: bounds.signal },
    );
    if (sourceIdentity(await stat(filePath, { bigint: true })) !== view.identity) {
      throw new Error('Codex rollout changed while its compressed read view was being created');
    }
    return output;
  } catch (error) {
    view.interrupted ||= bounds.signal?.aborted === true;
    await removeView(output);
    throw error;
  }
}

async function useCompressedView(
  filePath: string,
  bounds: CodexExternalSessionInvocationBounds,
  releases: (() => void)[],
): Promise<string> {
  for (;;) {
    throwIfCodexExternalSessionInvocationStopped(bounds);
    const identity = sourceIdentity(await stat(filePath, { bigint: true }));
    let view = views.get(filePath);
    let producesView = false;
    if (!view || view.identity !== identity) {
      producesView = true;
      if (view) {
        view.retired = true;
        releaseRetiredView(view);
      }
      const created: ReadView = { identity, readers: 0, retired: false, interrupted: false,
        ready: Promise.resolve().then(() => materializeView(filePath, created, bounds)) };
      view = created;
      views.set(filePath, view);
      void created.ready.catch(() => {
        if (views.get(filePath) === created) views.delete(filePath);
      });
    }
    const selected = view;
    selected.readers++;
    const release = () => {
      selected.readers--;
      releaseRetiredView(selected);
    };
    try {
      const remaining = bounds.deadlineAtMs === undefined ? Infinity : bounds.deadlineAtMs - Date.now();
      const deadlineSignal = Number.isFinite(remaining) && remaining <= 2_147_483_647
        ? AbortSignal.timeout(Math.max(0, Math.ceil(remaining))) : undefined;
      const signal = bounds.signal && deadlineSignal ? AbortSignal.any([bounds.signal, deadlineSignal])
        : bounds.signal ?? deadlineSignal;
      const ready = signal ? await awaitWithAbortSignal(selected.ready, signal) : await selected.ready;
      throwIfCodexExternalSessionInvocationStopped(bounds);
      releases.push(release);
      return ready;
    } catch (error) {
      release();
      throwIfCodexExternalSessionInvocationStopped(bounds);
      // A caller whose predecessor stopped can become the next producer.
      if (producesView || !selected.interrupted) throw error;
    }
  }
}

/**
 * Transcript paging and accounting need a seekable uncompressed byte view.
 * Keep one completed view per source version for the life of this process.
 * Retire a replaced view after its last reader releases it.
 */
export async function withCodexCompressedRolloutReadView<TStream extends Readonly<{ filePath: string }>, TResult>(
  streams: readonly TStream[],
  bounds: CodexExternalSessionInvocationBounds,
  read: (streams: readonly TStream[]) => Promise<TResult>,
): Promise<TResult> {
  if (!streams.some(stream => isCodexCompressedRolloutPath(stream.filePath))) return await read(streams);
  const releases: (() => void)[] = [];
  try {
    const readable: TStream[] = [];
    for (const stream of streams) {
      throwIfCodexExternalSessionInvocationStopped(bounds);
      const filePath = isCodexCompressedRolloutPath(stream.filePath)
        ? await useCompressedView(stream.filePath, bounds, releases) : stream.filePath;
      readable.push(filePath === stream.filePath ? stream : { ...stream, filePath });
    }
    return await read(readable);
  } finally {
    for (const release of releases) release();
  }
}

export function isCodexCompressedRolloutPath(path: string): boolean {
  return /\.jsonl\.zst$/i.test(path);
}
