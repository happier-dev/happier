/** @moduleRealm daemon */
import { createHash } from 'node:crypto';
import { open, type FileHandle } from 'node:fs/promises';

// Preserve the windows of the existing native append cursor formats.
const WITNESS_WINDOW_BYTES = 256;

type FileAppendWitness = Readonly<{
  witnessOffset: number;
  lastRecordWitness: string;
  headWitness: string;
}>;

function sha256Buffer(buffer: Buffer): string {
  return createHash('sha256').update(buffer).digest('base64url');
}

async function readSlice(filePath: string, offset: number, length: number, signal: AbortSignal): Promise<Buffer> {
  if (length <= 0) return Buffer.alloc(0);
  signal.throwIfAborted();
  const handle = await open(filePath, 'r');
  try {
    const buffer = Buffer.alloc(length);
    const { bytesRead } = await handle.read(buffer, 0, length, offset);
    return buffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

export async function computeFileAppendWitness(filePath: string, witnessEnd: number, signal: AbortSignal): Promise<FileAppendWitness> {
  const safeEnd = Math.max(0, witnessEnd);
  const witnessOffset = Math.max(0, safeEnd - WITNESS_WINDOW_BYTES);
  const tailLen = safeEnd - witnessOffset;
  const headLen = Math.min(WITNESS_WINDOW_BYTES, safeEnd);
  const tailBuf = await readSlice(filePath, witnessOffset, tailLen, signal);
  const headBuf = witnessOffset === 0 && headLen === tailLen
    ? tailBuf
    : await readSlice(filePath, 0, headLen, signal);
  return {
    witnessOffset,
    lastRecordWitness: sha256Buffer(tailBuf),
    headWitness: sha256Buffer(headBuf),
  };
}

export async function verifyFileAppendWitness(
  filePath: string,
  witnessEnd: number,
  expected: FileAppendWitness,
  signal: AbortSignal,
): Promise<boolean> {
  const expectedTailLen = witnessEnd - expected.witnessOffset;
  if (expectedTailLen < 0) return false;
  const tailBuf = await readSlice(filePath, expected.witnessOffset, expectedTailLen, signal);
  if (tailBuf.byteLength !== expectedTailLen || sha256Buffer(tailBuf) !== expected.lastRecordWitness) return false;
  const headLen = Math.min(WITNESS_WINDOW_BYTES, witnessEnd);
  const headBuf = expected.witnessOffset === 0 && headLen === expectedTailLen
    ? tailBuf
    : await readSlice(filePath, 0, headLen, signal);
  return headBuf.byteLength === headLen && sha256Buffer(headBuf) === expected.headWitness;
}

const COMBINED_WITNESS_WINDOW_BYTES = 8192;

export async function readFileHandleRange(handle: FileHandle, offset: number, length: number, signal?: AbortSignal): Promise<Buffer> {
  if (length <= 0) return Buffer.alloc(0);
  const buffer = Buffer.allocUnsafe(length);
  let totalRead = 0;
  while (totalRead < length) {
    signal?.throwIfAborted();
    const { bytesRead } = await handle.read(buffer, totalRead, length - totalRead, offset + totalRead);
    if (bytesRead === 0) break;
    totalRead += bytesRead;
  }
  signal?.throwIfAborted();
  return totalRead === length ? buffer : buffer.subarray(0, totalRead);
}

export function getFileBoundaryWitnessRanges(size: number): Readonly<{ headLength: number; tailLength: number }> {
  return size <= COMBINED_WITNESS_WINDOW_BYTES * 2
    ? { headLength: Math.max(0, size), tailLength: 0 }
    : { headLength: COMBINED_WITNESS_WINDOW_BYTES, tailLength: COMBINED_WITNESS_WINDOW_BYTES };
}

/** The released combined digest samples the head and tail of the same captured file prefix. */
export function hashFileBoundaryWitness(size: number, head?: Buffer, tail?: Buffer): string {
  const hash = createHash('sha256');
  hash.update(String(size)).update('\0');
  if (head) hash.update(head);
  if (tail) hash.update('\0').update(tail);
  return hash.digest('base64url');
}

export async function computeFileBoundaryWitness(
  handle: FileHandle | (() => Promise<FileHandle>),
  size: number,
  signal: AbortSignal,
): Promise<string> {
  const { headLength, tailLength } = getFileBoundaryWitnessRanges(size);
  if (headLength === 0) return hashFileBoundaryWitness(size);
  const file = typeof handle === 'function' ? await handle() : handle;
  const head = await readFileHandleRange(file, 0, headLength, signal);
  const tail = tailLength > 0 ? await readFileHandleRange(file, size - tailLength, tailLength, signal) : undefined;
  return hashFileBoundaryWitness(size, head, tail);
}
