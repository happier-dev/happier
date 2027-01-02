import { randomUUID } from 'node:crypto';
import type { Stats } from 'node:fs';
import { constants, copyFile, link, lstat, mkdir, open, rename, unlink } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';

/** Bytes that came from another computer, in memory or as a part of a received file. */
export type ArrivingFileContent = Uint8Array | Readonly<{ filePath: string; offsetBytes: number; sizeBytes: number }>;

/**
 * How the file here relates to the arriving one: `beginning` when it is an unchanged
 * beginning of it, `longer` when the arriving one is a beginning of the file here,
 * `unreadable` when the file here can't be compared.
 */
export type ArrivingFileState = 'absent' | 'same' | 'beginning' | 'longer' | 'different' | 'not_a_file' | 'unreadable';

const CHUNK_BYTES = 1024 * 1024;

const sizeOf = (content: ArrivingFileContent): number => content instanceof Uint8Array ? content.byteLength : content.sizeBytes;

async function* readChunks(content: ArrivingFileContent, limit: number): AsyncGenerator<Uint8Array> {
  if (content instanceof Uint8Array) {
    for (let offset = 0; offset < limit; offset += CHUNK_BYTES) yield content.subarray(offset, Math.min(offset + CHUNK_BYTES, limit));
    return;
  }
  const file = await open(content.filePath, 'r');
  try {
    const buffer = Buffer.allocUnsafe(CHUNK_BYTES);
    for (let offset = 0; offset < limit;) {
      const { bytesRead } = await file.read(buffer, 0, Math.min(CHUNK_BYTES, limit - offset), content.offsetBytes + offset);
      if (bytesRead === 0) throw new Error('The arriving file ends too early');
      yield buffer.subarray(0, bytesRead);
      offset += bytesRead;
    }
  } finally {
    await file.close();
  }
}

const isUnchanged = (before: Stats, after: Stats): boolean =>
  before.dev === after.dev && before.ino === after.ino && before.size === after.size && before.mtimeMs === after.mtimeMs;

type EqualContent = (existing: Uint8Array, arriving: Uint8Array) => boolean;

async function inspect(
  path: string,
  content: ArrivingFileContent,
  equalContent?: EqualContent,
): Promise<Readonly<{ state: ArrivingFileState; entry?: Stats }>> {
  const entry = await lstat(path).catch((error: NodeJS.ErrnoException) => error.code === 'ENOENT' ? 'absent' as const : 'unreadable' as const);
  if (typeof entry === 'string') return { state: entry };
  if (!entry.isFile()) return { state: 'not_a_file' };
  const size = sizeOf(content);
  const existing = await open(path, 'r').catch(() => null);
  if (!existing) return { state: 'unreadable' };
  try {
    let offset = 0;
    for await (const chunk of readChunks(content, Math.min(size, entry.size))) {
      const here = Buffer.allocUnsafe(chunk.byteLength);
      for (let read = 0; read < here.length;) {
        const { bytesRead } = await existing.read(here, read, here.length - read, offset + read);
        if (bytesRead === 0) return { state: 'different' };
        read += bytesRead;
      }
      if (!here.equals(chunk)) {
        if (!equalContent || !isUnchanged(entry, await existing.stat())) return { state: 'different' };
        const arriving = Buffer.alloc(size);
        let copied = 0;
        for await (const part of readChunks(content, size)) {
          arriving.set(part, copied);
          copied += part.byteLength;
        }
        const sameContent = equalContent(await existing.readFile(), arriving);
        const now = await lstat(path).catch(() => null);
        return { state: sameContent && now && isUnchanged(entry, now) ? 'same' : 'different' };
      }
      offset += chunk.byteLength;
    }
  } finally {
    await existing.close();
  }
  return { state: entry.size === size ? 'same' : entry.size < size ? 'beginning' : 'longer', entry };
}

export async function inspectArrivingFile(input: Readonly<{ path: string; content: ArrivingFileContent }>): Promise<ArrivingFileState> {
  return (await inspect(input.path, input.content)).state;
}

/**
 * Put an arriving copy in place without losing anything that is here. It is written
 * where nothing is, and it continues a file that is its unchanged beginning. Every
 * other file stays untouched and its state is returned; `same` means it is in place.
 * The complete copy lies beside the file before it takes the file's place.
 */
export async function placeArrivingFile(input: Readonly<{
  path: string;
  content: ArrivingFileContent;
  signal?: AbortSignal;
  /** Recognize equivalent representations without replacing the existing file. */
  equalContent?: EqualContent;
}>): Promise<ArrivingFileState> {
  const { path, content, signal, equalContent } = input;
  signal?.throwIfAborted();
  const found = await inspect(path, content, equalContent);
  signal?.throwIfAborted();
  if (found.state !== 'absent' && found.state !== 'beginning') return found.state;
  signal?.throwIfAborted();
  await mkdir(dirname(path), { recursive: true });
  const copy = join(dirname(path), `.happier-import-${basename(path)}.${randomUUID()}.tmp`);
  const file = await open(copy, 'wx', 0o600);
  try {
    try {
      for await (const chunk of readChunks(content, sizeOf(content))) {
        signal?.throwIfAborted();
        await file.writeFile(chunk);
      }
    } finally {
      await file.close();
    }
    signal?.throwIfAborted();
    if (found.entry) {
      const now = await lstat(path).catch(() => null);
      if (!now || !isUnchanged(found.entry, now)) return now ? 'different' : 'absent';
      await rename(copy, path);
    } else {
      try {
        // Some drives have no hard links; an exclusive copy replaces nothing either.
        await link(copy, path).catch(async () => await copyFile(copy, path, constants.COPYFILE_EXCL));
      } catch (error) {
        // Somebody else was first: only an equal file counts as in place.
        const { state } = await inspect(path, content, equalContent);
        if (state === 'absent') throw error;
        return state;
      }
    }
    return 'same';
  } finally {
    await unlink(copy).catch(() => undefined);
  }
}
