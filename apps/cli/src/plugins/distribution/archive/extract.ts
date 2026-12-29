import { constants } from 'node:fs';
import { lstat, mkdir, mkdtemp, open, rm } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGunzip } from 'node:zlib';

import { ArchiveExpandedByteLimitError, consumeTarInput } from '@happier-dev/release-runtime/archiveExtraction';
import type { ReadEntry } from 'tar';

import { logger } from '@/ui/logger';

import { createStreamingIntegrityVerifier } from '../integrity';
import { createPortablePathRegistry, readPortableArchiveEntryPath } from './path';
import {
  DEFAULT_PORTABLE_ARCHIVE_LIMITS,
  PortableArchiveError,
  type ExtractedPortableArchive,
  type PortableArchiveErrorCode,
  type PortableArchiveFile,
  type PortableArchiveLimits,
} from './types';

type OwnedExtractionState = { cleanupPromise: Promise<void> | null };
const ownedExtractions = new WeakMap<ExtractedPortableArchive, OwnedExtractionState>();

export type ExtractPortableTarGzipArchiveParams = Readonly<{
  archivePath: string;
  expectedArchiveBytes: number;
  expectedIntegrity: string;
  stagingParentPath: string;
  stripRootDirectory: string;
  limits?: Partial<PortableArchiveLimits>;
  signal?: AbortSignal;
}>;

function error(code: PortableArchiveErrorCode, message: string, cause?: unknown): PortableArchiveError {
  return new PortableArchiveError(code, message, cause instanceof Error ? { cause } : undefined);
}

function mergeLimits(overrides: Partial<PortableArchiveLimits> | undefined): PortableArchiveLimits {
  const limits = { ...DEFAULT_PORTABLE_ARCHIVE_LIMITS, ...overrides };
  for (const [name, value] of Object.entries(limits)) {
    if (value !== null && (!Number.isFinite(value) || value < 0)) {
      throw error('archive_source_invalid', `Archive limit ${name} must be a non-negative finite number`);
    }
  }
  return limits;
}

function classifyUnexpectedFailure(cause: unknown): PortableArchiveError {
  if (cause instanceof PortableArchiveError) return cause;
  if (cause instanceof ArchiveExpandedByteLimitError) {
    return error('archive_limit_expanded_bytes', 'Archive exceeds expanded-byte limit', cause);
  }
  const code = (cause as NodeJS.ErrnoException | null)?.code;
  if (code === 'ABORT_ERR') return error('archive_aborted', 'Archive extraction was aborted', cause);
  return error('archive_format_invalid', 'Archive could not be extracted safely', cause);
}

export async function extractPortableTarGzipArchive(
  params: ExtractPortableTarGzipArchiveParams,
): Promise<ExtractedPortableArchive> {
  const limits = mergeLimits(params.limits);
  if (params.signal?.aborted) throw error('archive_aborted', 'Archive extraction was aborted');
  if (!Number.isSafeInteger(params.expectedArchiveBytes) || params.expectedArchiveBytes <= 0) {
    throw error('archive_source_invalid', 'Expected archive byte length must be a positive safe integer');
  }

  let verifier: ReturnType<typeof createStreamingIntegrityVerifier>;
  try {
    verifier = createStreamingIntegrityVerifier(params.expectedIntegrity);
  } catch (cause) {
    throw error('archive_integrity_invalid', 'Archive integrity declaration is invalid', cause);
  }

  const sourceStat = await lstat(params.archivePath).catch((cause: unknown) => {
    throw error('archive_source_invalid', 'Archive source is unavailable', cause);
  });
  if (!sourceStat.isFile() || sourceStat.isSymbolicLink() || sourceStat.size !== params.expectedArchiveBytes) {
    throw error('archive_source_invalid', 'Archive source is not the exact downloaded regular file');
  }

  let operationRoot: string;
  try {
    await mkdir(params.stagingParentPath, { recursive: true });
    operationRoot = await mkdtemp(join(params.stagingParentPath, '.candidate-'));
  } catch (cause) {
    throw error('archive_source_invalid', 'Archive staging root could not be created', cause);
  }
  const cleanFailedExtraction = () => rm(operationRoot, { recursive: true, force: true }).catch((error: unknown) => {
    logger.warnLocalFile('[PLUGIN ARCHIVE] Could not clean up a failed extraction directory', { error: error instanceof Error ? error.message : String(error) });
  });
  const extractedRoot = join(operationRoot, 'root');
  try {
    await mkdir(extractedRoot, { recursive: false });
  } catch (cause) {
    await cleanFailedExtraction();
    throw error('archive_source_invalid', 'Archive extraction root could not be created', cause);
  }

  const abortController = new AbortController();
  const onExternalAbort = () => abortController.abort(params.signal?.reason);
  params.signal?.addEventListener('abort', onExternalAbort, { once: true });
  if (params.signal?.aborted) onExternalAbort();

  const pathRegistry = createPortablePathRegistry();
  const inventory: PortableArchiveFile[] = [];
  let entryCount = 0;
  let fileCount = 0;
  let expandedBytes = 0;
  const fileMetadata = new WeakMap<ReadEntry, Readonly<{ path: string; size: number; kind: 'file' | 'directory' }>>();

  const filter = (rawPath: string, entry: ReadEntry): boolean => {
    abortController.signal.throwIfAborted();
    entryCount += 1;
    if (limits.maxEntries !== null && entryCount > limits.maxEntries) throw error('archive_limit_entries', 'Archive contains too many entries');
    if (entry.type !== 'File' && entry.type !== 'OldFile' && entry.type !== 'Directory') {
      throw error('archive_entry_type_unsupported', `Archive entry type is unsupported: ${entry.type}`);
    }
    const portable = readPortableArchiveEntryPath({
      rawPath,
      expectedRootDirectory: params.stripRootDirectory,
      entry,
      maxPathBytes: limits.maxPathBytes,
      maxPathDepth: limits.maxPathDepth,
    });
    if (portable.isRootDirectory) return false;
    pathRegistry.add(portable.relativePath, portable.kind);
    if (portable.kind === 'directory') {
      fileMetadata.set(entry, { path: portable.relativePath, size: 0, kind: 'directory' });
      return true;
    }

    fileCount += 1;
    if (limits.maxFiles !== null && fileCount > limits.maxFiles) throw error('archive_limit_files', 'Archive contains too many files');
    if (!Number.isSafeInteger(entry.size) || entry.size < 0 || (limits.maxFileBytes !== null && entry.size > limits.maxFileBytes)) {
      throw error('archive_limit_file_bytes', `Archive file exceeds its byte limit: ${portable.relativePath}`);
    }
    expandedBytes += entry.size;
    if (limits.maxExpandedBytes !== null && expandedBytes > limits.maxExpandedBytes) throw error('archive_limit_expanded_bytes', 'Archive exceeds expanded-byte limit');
    if (limits.maxCompressionRatio !== null && expandedBytes / params.expectedArchiveBytes > limits.maxCompressionRatio) {
      throw error('archive_limit_compression_ratio', 'Archive exceeds compression-ratio limit');
    }

    fileMetadata.set(entry, { path: portable.relativePath, size: entry.size, kind: 'file' });
    return true;
  };

  const createdDirs = new Set<string>([extractedRoot]);
  const ensureDir = async (dirPath: string): Promise<void> => {
    if (createdDirs.has(dirPath)) return;
    await mkdir(dirPath, { recursive: true });
    let current = dirPath;
    while (current.length >= extractedRoot.length && !createdDirs.has(current)) {
      createdDirs.add(current);
      const parent = dirname(current);
      if (parent === current) break;
      current = parent;
    }
  };

  const extractEntry = async (entry: ReadEntry): Promise<void> => {
    const metadata = fileMetadata.get(entry);
    if (!metadata) return;
    const destinationPath = join(extractedRoot, metadata.path);
    if (metadata.kind === 'directory') {
      await mkdir(destinationPath, { recursive: true, mode: typeof entry.mode === 'number' ? (entry.mode | 0o700) & 0o7777 : 0o777 });
      createdDirs.add(destinationPath);
      abortController.signal.throwIfAborted();
      return;
    }
    await ensureDir(dirname(destinationPath));
    abortController.signal.throwIfAborted();
    const fileMode = typeof entry.mode === 'number' ? entry.mode & 0o7777 : 0o666;
    const digest = createHash('sha256');
    let seenBytes = 0;
    const file = await open(destinationPath, 'wx', fileMode);
    try {
      abortController.signal.throwIfAborted();
      for await (const rawChunk of entry.body) {
        abortController.signal.throwIfAborted();
        const chunk = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk);
        seenBytes += chunk.byteLength;
        digest.update(chunk);
        if (chunk.byteLength > 0) {
          let offset = 0;
          while (offset < chunk.byteLength) {
            const { bytesWritten } = await file.write(chunk, offset, chunk.byteLength - offset);
            offset += bytesWritten;
          }
        }
      }
      if (seenBytes !== metadata.size) {
        throw error('archive_format_invalid', `Archive file size did not match header: ${metadata.path}`);
      }
      inventory.push({
        path: metadata.path,
        byteLength: seenBytes,
        digest: `sha256:${digest.digest('hex')}`,
      });
    } finally {
      await file.close();
    }
  };

  const integrityTransform = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      verifier.update(chunk);
      callback(null, chunk);
    },
  });

  try {
    const noFollow = typeof constants.O_NOFOLLOW === 'number' ? constants.O_NOFOLLOW : 0;
    const { list: listTar } = await import('tar');
    const sourceHandle = await open(params.archivePath, constants.O_RDONLY | noFollow);
    try {
      await pipeline(
        sourceHandle.createReadStream({ autoClose: false }),
        integrityTransform,
        createGunzip(),
        (source: AsyncIterable<Uint8Array>) => consumeTarInput(source, limits, (tarOptions) => listTar({
          ...tarOptions,
          strict: true,
          filter,
          onEntry: extractEntry,
        })),
        { signal: abortController.signal },
      );
    } finally {
      await sourceHandle.close();
    }
    abortController.signal.throwIfAborted();
    if (!verifier.verify()) throw error('archive_integrity_mismatch', 'Archive integrity did not match downloaded candidate');
    inventory.sort((left, right) => left.path.localeCompare(right.path));
    const result: ExtractedPortableArchive = Object.freeze({
      rootPath: extractedRoot,
      inventory: Object.freeze(inventory),
    });
    ownedExtractions.set(result, { cleanupPromise: null });
    return result;
  } catch (cause) {
    const abortReason = abortController.signal.aborted ? abortController.signal.reason : undefined;
    const failure = abortReason instanceof PortableArchiveError
      ? abortReason
      : params.signal?.aborted
        ? error('archive_aborted', 'Archive extraction was aborted', cause)
        : classifyUnexpectedFailure(cause);
    await cleanFailedExtraction();
    throw failure;
  } finally {
    params.signal?.removeEventListener('abort', onExternalAbort);
  }
}

export function cleanupExtractedPortableArchive(archive: ExtractedPortableArchive): Promise<void> {
  const state = ownedExtractions.get(archive);
  if (!state) return Promise.reject(new Error('Refusing to clean a path without an operation-owned extraction handle'));
  if (state.cleanupPromise) return state.cleanupPromise;
  const cleanupPromise = rm(dirname(archive.rootPath), { recursive: true, force: true })
    .then(() => { ownedExtractions.delete(archive); })
    .catch((cause: unknown) => {
      state.cleanupPromise = null;
      throw cause;
    });
  state.cleanupPromise = cleanupPromise;
  return cleanupPromise;
}
