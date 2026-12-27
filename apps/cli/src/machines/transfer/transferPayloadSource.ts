import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { open, stat, type FileHandle } from 'node:fs/promises';

import { createTransferManifestHash } from '@happier-dev/transfers/node';

type TransferPayloadDispose = () => Promise<void> | void;

type TransferPayloadSourceBase = Readonly<{
  sizeBytes?: number;
  manifestHash?: string;
  name?: string;
  dispose?: TransferPayloadDispose;
  /** Retained native authority; checked even when open/chunk bytes are cached. */
  assertCurrentAuthority?: () => Promise<void>;
}>;

export type TransferPayloadSource =
  | Readonly<TransferPayloadSourceBase & {
      /** The native filesystem child owns every descriptor and temporary file. */
      kind: 'native';
      sizeBytes: number;
      manifestHash: string;
      readChunk: (input: Readonly<{ offset: number; length: number }>) => Promise<Buffer>;
    }>
  | Readonly<TransferPayloadSourceBase & {
      kind: 'buffer';
      payload: Buffer;
    }>
  | Readonly<TransferPayloadSourceBase & {
      kind: 'file';
      filePath: string;
      sourceOffsetBytes?: number;
    }>;

export function createBufferTransferPayloadSource(payload: Buffer): Extract<TransferPayloadSource, { kind: 'buffer' }> {
  return {
    kind: 'buffer',
    payload,
    sizeBytes: payload.length,
    manifestHash: createTransferManifestHash(payload),
  };
}

export function createFileTransferPayloadSource(input: Readonly<{
  filePath: string;
  sizeBytes?: number;
  manifestHash?: string;
  name?: string;
  sourceOffsetBytes?: number;
  dispose?: TransferPayloadDispose;
}>): Extract<TransferPayloadSource, { kind: 'file' }> {
  const sizeBytes =
    typeof input.sizeBytes === 'number' && Number.isFinite(input.sizeBytes) && input.sizeBytes >= 0
      ? Math.floor(input.sizeBytes)
      : undefined;
  const sourceOffsetBytes = Number.isSafeInteger(input.sourceOffsetBytes)
    && (input.sourceOffsetBytes ?? 0) >= 0
    ? input.sourceOffsetBytes
    : undefined;
  return {
    kind: 'file',
    filePath: input.filePath,
    ...(typeof sourceOffsetBytes === 'number' ? { sourceOffsetBytes } : {}),
    ...(typeof sizeBytes === 'number' ? { sizeBytes } : {}),
    ...(typeof input.manifestHash === 'string' ? { manifestHash: input.manifestHash } : {}),
    ...(typeof input.name === 'string' && input.name.length > 0 ? { name: input.name } : {}),
    ...(input.dispose ? { dispose: input.dispose } : {}),
  };
}

export async function resolveTransferPayloadSizeBytes(source: TransferPayloadSource): Promise<number> {
  if (source.kind === 'native') return source.sizeBytes;
  if (source.kind === 'buffer') {
    return typeof source.sizeBytes === 'number' && Number.isFinite(source.sizeBytes) && source.sizeBytes >= 0
      ? source.sizeBytes
      : source.payload.length;
  }
  const fileStats = await stat(source.filePath);
  const sourceOffsetBytes = source.sourceOffsetBytes ?? 0;
  const sizeBytes = typeof source.sizeBytes === 'number' && Number.isFinite(source.sizeBytes) && source.sizeBytes >= 0
    ? source.sizeBytes
    : fileStats.size - sourceOffsetBytes;
  if (sourceOffsetBytes > fileStats.size || sizeBytes > fileStats.size - sourceOffsetBytes) {
    throw new Error('Transfer payload range exceeds the source file');
  }
  return sizeBytes;
}

export async function resolveTransferPayloadManifestHash(source: TransferPayloadSource): Promise<string> {
  if (source.kind === 'native') return source.manifestHash;
  if (typeof source.manifestHash === 'string' && source.manifestHash.length > 0) {
    return source.manifestHash;
  }
  if (source.kind === 'buffer') {
    return createTransferManifestHash(source.payload);
  }
  return await createTransferManifestHashFromFile(
    source.filePath,
    source.sourceOffsetBytes ?? 0,
    await resolveTransferPayloadSizeBytes(source),
  );
}

async function createTransferManifestHashFromFile(filePath: string, sourceOffsetBytes: number, sizeBytes: number): Promise<string> {
  const hash = createHash('sha256');
  if (sizeBytes === 0) return `sha256:${hash.digest('hex')}`;
  await new Promise<void>((resolve, reject) => {
    const stream = createReadStream(filePath, {
      start: sourceOffsetBytes,
      end: sourceOffsetBytes + sizeBytes - 1,
    });
    stream.on('data', (chunk) => {
      hash.update(chunk as Buffer);
    });
    stream.on('error', reject);
    stream.on('end', () => resolve());
  });
  return `sha256:${hash.digest('hex')}`;
}

export function resolveTransferPayloadChunkRange(
  sourceOffsetBytes: number | undefined,
  sizeBytes: number,
  input: Readonly<{ offset: number; length: number }>,
): Readonly<{ offset: number; length: number }> | null {
  if (!Number.isSafeInteger(input.offset) || input.offset < 0 || input.offset >= sizeBytes || input.length <= 0) {
    return null;
  }
  return {
    offset: (sourceOffsetBytes ?? 0) + input.offset,
    length: Math.min(input.length, sizeBytes - input.offset),
  };
}

export async function readTransferPayloadFileChunk(
  file: FileHandle,
  range: Readonly<{ offset: number; length: number }>,
): Promise<Buffer> {
  const buffer = Buffer.allocUnsafe(range.length);
  const { bytesRead } = await file.read(buffer, 0, range.length, range.offset);
  return buffer.subarray(0, bytesRead);
}

export type TransferPayloadChunkReader = Readonly<{
  readChunk: (input: Readonly<{ offset: number; length: number }>) => Promise<Buffer>;
  close: () => Promise<void>;
}>;

/**
 * Reusable chunk reader that resolves size once and keeps a single open FileHandle
 * across multi-chunk file transfers instead of repeating stat+open+close per chunk.
 */
export function createTransferPayloadChunkReader(
  source: TransferPayloadSource,
  preResolvedSizeBytes?: number,
): TransferPayloadChunkReader {
  let cachedSizeBytes =
    typeof preResolvedSizeBytes === 'number' && Number.isSafeInteger(preResolvedSizeBytes) && preResolvedSizeBytes >= 0
      ? preResolvedSizeBytes
      : null;
  let fileHandle: FileHandle | null = null;
  let closed = false;

  return {
    async readChunk(input) {
      if (closed) {
        throw new Error('Transfer payload chunk reader already closed');
      }
      if (source.kind === 'buffer') {
        if (!Number.isSafeInteger(input.offset) || input.offset < 0 || input.offset >= source.payload.length || input.length <= 0) {
          return Buffer.alloc(0);
        }
        return source.payload.subarray(input.offset, input.offset + input.length);
      }
      if (cachedSizeBytes === null) {
        cachedSizeBytes = await resolveTransferPayloadSizeBytes(source);
      }
      const range = resolveTransferPayloadChunkRange(source.kind === 'file' ? source.sourceOffsetBytes : undefined, cachedSizeBytes, input);
      if (!range) return Buffer.alloc(0);
      if (source.kind === 'native') return await source.readChunk(range);
      if (!fileHandle) fileHandle = await open(source.filePath, 'r');
      return await readTransferPayloadFileChunk(fileHandle, range);
    },
    async close() {
      if (closed) return;
      closed = true;
      const handle = fileHandle;
      fileHandle = null;
      if (handle) {
        await handle.close();
      }
    },
  };
}

export async function readTransferPayloadChunk(input: Readonly<{
  source: TransferPayloadSource;
  offset: number;
  length: number;
}>): Promise<Buffer> {
  if (input.source.kind === 'buffer') {
    return Buffer.from(input.source.payload.subarray(input.offset, input.offset + input.length));
  }
  const sizeBytes = await resolveTransferPayloadSizeBytes(input.source);
  const range = resolveTransferPayloadChunkRange(input.source.kind === 'file' ? input.source.sourceOffsetBytes : undefined, sizeBytes, input);
  if (!range) return Buffer.alloc(0);
  if (input.source.kind === 'native') return await input.source.readChunk(range);
  const file = await open(input.source.filePath, 'r');
  try {
    return await readTransferPayloadFileChunk(file, range);
  } finally {
    await file.close();
  }
}

export async function disposeTransferPayloadSource(source: TransferPayloadSource | null | undefined): Promise<void> {
  await source?.dispose?.();
}
