import { createReadStream, createWriteStream } from 'node:fs';
import { type FileHandle } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createZstdDecompress } from 'node:zlib';
import { createHappierTempDir, removeHappierTempDirAsync } from '@happier-dev/plugin-sdk/fs';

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

/**
 * A Zstandard stream does not expose random access. Give the existing byte
 * pager a seekable view for the duration of this invocation and leave the
 * vendor file in place. The caller retains the original identity and cursors.
 */
export async function withCodexCompressedRolloutReadView<TStream extends Readonly<{ filePath: string }>, TResult>(
  streams: readonly TStream[],
  bounds: CodexExternalSessionInvocationBounds,
  read: (streams: readonly TStream[]) => Promise<TResult>,
): Promise<TResult> {
  if (!streams.some(stream => isCodexCompressedRolloutPath(stream.filePath))) return await read(streams);
  const directory = await createHappierTempDir({ purpose: 'happier-codex-rollout-read' });
  try {
    const readable: TStream[] = [];
    for (const [index, stream] of streams.entries()) {
      throwIfCodexExternalSessionInvocationStopped(bounds);
      if (!isCodexCompressedRolloutPath(stream.filePath)) {
        readable.push(stream);
        continue;
      }
      const filePath = join(directory, `${index}-${basename(stream.filePath, '.zst')}`);
      await pipeline(
        createReadStream(stream.filePath),
        createZstdDecompress(),
        new Transform({
          transform(chunk: Buffer, _encoding, callback) {
            try {
              throwIfCodexExternalSessionInvocationStopped(bounds);
              callback(null, chunk);
            } catch (error) {
              callback(error instanceof Error ? error : new Error('Codex rollout read stopped', { cause: error }));
            }
          },
        }),
        createWriteStream(filePath, { mode: 0o600 }),
        { signal: bounds.signal },
      );
      readable.push({ ...stream, filePath });
    }
    return await read(readable);
  } finally {
    await removeHappierTempDirAsync(directory).catch(error => {
      bounds.logger?.debug('[codex] Compressed rollout read view cleanup failed', {
        code: error && typeof error === 'object' && 'code' in error ? error.code : undefined,
      });
    });
  }
}

export function isCodexCompressedRolloutPath(path: string): boolean {
  return /\.jsonl\.zst$/i.test(path);
}
