import { constants, createWriteStream } from 'node:fs';
import { chmod, lstat, mkdir, mkdtemp, open, readdir, rename, rm, rmdir, symlink } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { Readable, Transform, Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createInflateRaw } from 'node:zlib';

import type * as tar from 'tar';
import type * as yauzl from 'yauzl';

import { assertArchiveSymlinkTargetsAreContained } from './archiveSymlinkContainment.js';
import { createTarDecompressionStreams, resolveReleaseArchiveFormat, type TarArchiveCompression, type TarDecompressionStreams } from './archiveFormats.js';

export { resolveReleaseArchiveFormat } from './archiveFormats.js';

const WINDOWS_INVALID_PATH_CHARACTER = /[\u0000-\u001f<>:"|?*]/u;
const WINDOWS_RESERVED_PATH_SEGMENT = /^(?:con|prn|aux|nul|com[1-9\u00b9\u00b2\u00b3]|lpt[1-9\u00b9\u00b2\u00b3])(?:\.|$)/iu;
const MAX_TAR_METADATA_ENTRY_BYTES = 1024 * 1024;
// A symlink target is a path, and the longest path any supported platform accepts is PATH_MAX
// (4096 on Linux, 1024 on macOS). The target is read fully into memory before the link is created,
// so this is the bound that keeps that read proportionate to what a real target can be.
const MAX_SYMLINK_TARGET_BYTES = 4096;

export class ArchiveExpandedByteLimitError extends Error {
  readonly code = 'archive-expanded-byte-limit';

  constructor() {
    super('[release-runtime] archive exceeds expanded-byte limit');
    this.name = 'ArchiveExpandedByteLimitError';
  }
}

export type ArchiveExtractionLimits = Readonly<{
  maxArchiveBytes: number;
  maxEntries: number;
  maxFiles: number;
  maxFileBytes: number;
  maxExpandedBytes: number;
  maxCompressionRatio: number;
  timeoutMs: number;
}>;

export const DEFAULT_ARCHIVE_EXTRACTION_LIMITS: ArchiveExtractionLimits = Object.freeze({
  maxArchiveBytes: 512 * 1024 * 1024,
  maxEntries: 20_000,
  maxFiles: 10_000,
  maxFileBytes: 256 * 1024 * 1024,
  maxExpandedBytes: 1024 * 1024 * 1024,
  maxCompressionRatio: 100,
  timeoutMs: 120_000,
});

const FIRST_PARTY_RELEASE_MAX_EXPANDED_BYTES = 4 * 1024 * 1024 * 1024;

// Checksum-verified Happier payloads include native executables larger than the
// generic per-file limit. Bound them by the existing first-party expansion budget.
export const FIRST_PARTY_RELEASE_ARCHIVE_EXTRACTION_LIMITS: ArchiveExtractionLimits = Object.freeze({
  ...DEFAULT_ARCHIVE_EXTRACTION_LIMITS,
  maxArchiveBytes: 1024 * 1024 * 1024,
  maxEntries: 250_000,
  maxFiles: 100_000,
  maxFileBytes: FIRST_PARTY_RELEASE_MAX_EXPANDED_BYTES,
  maxExpandedBytes: FIRST_PARTY_RELEASE_MAX_EXPANDED_BYTES,
  timeoutMs: 10 * 60_000,
});

type ArchiveEntryKind = 'directory' | 'file';
/**
 * Kinds the entry-path validator understands. The exported tar inventory used
 * by file-only consumers still rejects links.
 *
 * For every ownership rule below (prefix conflicts, duplicate paths) a symlink behaves as a
 * NON-DIRECTORY: nothing in the archive may be declared beneath one.
 */
type ArchiveEntryPathKind = ArchiveEntryKind | 'symlink';

function mergeArchiveExtractionLimits(
  overrides: Partial<ArchiveExtractionLimits> | undefined,
): ArchiveExtractionLimits {
  const limits = { ...DEFAULT_ARCHIVE_EXTRACTION_LIMITS, ...overrides };
  for (const [name, value] of Object.entries(limits)) {
    if (!Number.isFinite(value) || value < 0) {
      throw new Error(`[release-runtime] archive limit ${name} must be a non-negative finite number`);
    }
  }
  return limits;
}

type ArchiveBudget = Readonly<{
  account: (kind: ArchiveEntryKind, byteLength: number) => void;
}>;

function createOpenArchiveRangeStream(
  archiveFile: FileHandle,
  start: number,
  endExclusive: number,
): Readable {
  async function* readRange() {
    let position = start;
    while (position < endExclusive) {
      const buffer = Buffer.allocUnsafe(Math.min(64 * 1024, endExclusive - position));
      const { bytesRead } = await archiveFile.read(buffer, 0, buffer.byteLength, position);
      if (bytesRead === 0) {
        throw new Error('[release-runtime] archive source was truncated during extraction');
      }
      position += bytesRead;
      yield bytesRead === buffer.byteLength ? buffer : buffer.subarray(0, bytesRead);
    }
  }
  return Readable.from(readRange());
}

function createArchiveBudget(params: Readonly<{
  archiveBytes: number;
  limits: ArchiveExtractionLimits;
}>): ArchiveBudget {
  let entryCount = 0;
  let fileCount = 0;
  let expandedBytes = 0;

  return {
    account: (kind, byteLength) => {
      entryCount += 1;
      if (entryCount > params.limits.maxEntries) {
        throw new Error('[release-runtime] archive contains too many entries');
      }
      if (kind === 'directory') return;
      if (kind === 'file') {
        fileCount += 1;
        if (fileCount > params.limits.maxFiles) {
          throw new Error('[release-runtime] archive contains too many files');
        }
      }
      if (!Number.isSafeInteger(byteLength) || byteLength < 0) {
        throw new Error('[release-runtime] archive file has an invalid byte length');
      }
      if (byteLength > params.limits.maxFileBytes) {
        throw new Error('[release-runtime] archive file exceeds its byte limit');
      }
      expandedBytes += byteLength;
      if (expandedBytes > params.limits.maxExpandedBytes) {
        throw new ArchiveExpandedByteLimitError();
      }
      if (expandedBytes / Math.max(1, params.archiveBytes) > params.limits.maxCompressionRatio) {
        throw new Error('[release-runtime] archive exceeds compression ratio limit');
      }
    },
  };
}

async function loadRejectNestedTarCompression(): Promise<tar.Codec> {
  const tarMod = await import('tar');
  const tarCompressionCodecs = [...tarMod.zlibCodecs(), tarMod.gzip];
  return {
    name: 'decompressed tar',
    headLength: Math.max(...tarCompressionCodecs.map((codec) => codec.headLength)),
    detect: (head) => tarCompressionCodecs.some((codec) => codec.detect(head)),
    decompress() {
      throw new Error('[release-runtime] tar input contains nested compression');
    },
  };
}

export async function consumeTarInput(
  source: AsyncIterable<Uint8Array>,
  limits: Readonly<{ maxExpandedBytes: number | null; maxEntries: number | null }>,
  consume: (options: Readonly<{
    input: AsyncIterable<Uint8Array>;
    codecs: tar.Codec[];
    maxMetaEntrySize: number;
  }>) => Promise<void>,
): Promise<void> {
  // Each admitted entry allows its file body, one bounded metadata record,
  // and a tar header plus body padding. The parser bounds individual metadata.
  const maxTarBytes = (limits.maxExpandedBytes ?? Infinity)
    + (limits.maxEntries ?? Infinity) * (MAX_TAR_METADATA_ENTRY_BYTES + 1024);
  const chunks = source[Symbol.asyncIterator]();
  let tarBytes = 0;
  const next = async () => {
    const chunk = await chunks.next();
    if (!chunk.done) {
      tarBytes += chunk.value.byteLength;
      if (tarBytes > maxTarBytes) throw new ArchiveExpandedByteLimitError();
    }
    return chunk;
  };
  // The parser can stop at the end marker. The pipeline retains ownership
  // so it can also verify the compression trailer and whole input.
  const rejectNestedTarCompression = await loadRejectNestedTarCompression();
  await consume({
    input: { [Symbol.asyncIterator]: () => ({ next }) },
    codecs: [rejectNestedTarCompression],
    maxMetaEntrySize: MAX_TAR_METADATA_ENTRY_BYTES,
  });
  while (!(await next()).done) {
    // Drain any bytes remaining after the tar end marker.
  }
}

function pipelineTarInput(
  streams: TarDecompressionStreams,
  consume: (chunks: AsyncIterable<Uint8Array>) => Promise<void>,
  signal: AbortSignal,
): Promise<void> {
  const options = { signal };
  return streams.length === 2
    ? pipeline(streams[0], streams[1], consume, options)
    : pipeline(streams[0], consume, options);
}

type ArchiveAbortContext = Readonly<{
  abort: (error: unknown) => void;
  dispose: () => void;
  signal: AbortSignal;
  throwIfAborted: () => void;
}>;

export class ArchiveExtractionTimeoutError extends Error {
  constructor() {
    super('[release-runtime] archive extraction timed out');
    this.name = 'ArchiveExtractionTimeoutError';
  }
}

// Timer handles are OS boundary values; native UI type consumers may see a numeric timer declaration.
function unrefArchiveTimeout(timeout: unknown): void {
  if (typeof timeout === 'object' && timeout !== null && 'unref' in timeout && typeof timeout.unref === 'function') {
    timeout.unref();
  }
}

function createArchiveAbortContext(params: Readonly<{
  externalSignal?: AbortSignal;
  timeoutMs: number | null;
}>): ArchiveAbortContext {
  if (params.externalSignal?.aborted) {
    throw params.externalSignal.reason;
  }
  if (params.timeoutMs === 0) {
    throw new ArchiveExtractionTimeoutError();
  }

  const controller = new AbortController();
  const abort = (error: unknown) => {
    if (!controller.signal.aborted) controller.abort(error);
  };
  const onExternalAbort = () => abort(params.externalSignal?.reason);
  params.externalSignal?.addEventListener('abort', onExternalAbort, { once: true });
  const timeout = params.timeoutMs === null
    ? null
    : setTimeout(
        () => abort(new ArchiveExtractionTimeoutError()),
        params.timeoutMs,
      );
  unrefArchiveTimeout(timeout);

  return {
    abort,
    dispose: () => {
      if (timeout !== null) clearTimeout(timeout);
      params.externalSignal?.removeEventListener('abort', onExternalAbort);
    },
    signal: controller.signal,
    throwIfAborted: () => {
      if (!controller.signal.aborted) return;
      throw controller.signal.reason;
    },
  };
}

export type InspectedTarArchiveEntry = Readonly<{
  path: string;
  kind: ArchiveEntryKind;
  mode: number | null;
  uid: number | null;
  gid: number | null;
}>;

function normalizeArchiveEntryPath(rawPath: string, kind: ArchiveEntryPathKind): string | null {
  if (String(rawPath).includes('\\')) {
    throw new Error(`[release-runtime] archive entry has a non-portable separator: ${rawPath}`);
  }
  const pathWithPortableSeparators = String(rawPath).replaceAll('\\', '/');
  if (
    !pathWithPortableSeparators
    || pathWithPortableSeparators.startsWith('/')
    || pathWithPortableSeparators.startsWith('//')
    || /^[a-z]:/iu.test(pathWithPortableSeparators)
  ) {
    throw new Error(`[release-runtime] archive entry has an absolute or empty path: ${rawPath}`);
  }

  const rawSegments = pathWithPortableSeparators.split('/');
  if (kind === 'directory' && rawSegments.at(-1) === '') rawSegments.pop();
  const portableSegments: string[] = [];
  for (const rawSegment of rawSegments) {
    if (rawSegment === '.') continue;
    if (!rawSegment || rawSegment === '..') {
      throw new Error(`[release-runtime] archive entry has a non-portable path: ${rawPath}`);
    }

    const segment = rawSegment.normalize('NFC');
    if (
      WINDOWS_INVALID_PATH_CHARACTER.test(segment)
      || /[. ]$/u.test(segment)
      || WINDOWS_RESERVED_PATH_SEGMENT.test(segment)
    ) {
      throw new Error(`[release-runtime] archive entry has a Windows-invalid path: ${rawPath}`);
    }
    portableSegments.push(segment);
  }

  if (portableSegments.length === 0 && kind === 'directory') return null;
  if (portableSegments.length === 0) {
    throw new Error(`[release-runtime] archive entry has an empty path: ${rawPath}`);
  }
  return portableSegments.join('/');
}

function createArchiveEntryValidator(
  allowedEntryRoots?: readonly string[],
): (rawPath: string, kind: ArchiveEntryPathKind) => string | null {
  const canonicalPrefixesByPortablePath = new Map<string, string>();
  const explicitEntryPaths = new Set<string>();
  const explicitEntryKindsByPortablePath = new Map<string, ArchiveEntryPathKind>();
  const implicitDirectoryPaths = new Set<string>();
  const normalizedAllowedEntryRoots = allowedEntryRoots?.map((root) => {
    const normalizedRoot = normalizeArchiveEntryPath(root, 'directory');
    if (normalizedRoot === null) {
      throw new Error('[release-runtime] allowed archive entry root must not be the archive root');
    }
    return normalizedRoot;
  });

  return (rawPath, kind) => {
    const portablePath = normalizeArchiveEntryPath(rawPath, kind);
    if (portablePath === null) return null;
    const portableSegments = portablePath.split('/');
    if (
      normalizedAllowedEntryRoots
      && !normalizedAllowedEntryRoots.some((root) => (
        portablePath === root
        || portablePath.startsWith(`${root}/`)
        || root.startsWith(`${portablePath}/`)
      ))
    ) {
      throw new Error(
        `[release-runtime] archive entry is outside an allowed entry root: ${rawPath}`,
      );
    }
    const collisionKey = portablePath.toLowerCase();
    if (explicitEntryPaths.has(collisionKey)) {
      throw new Error(
        `[release-runtime] duplicate archive entry path: ${rawPath}`,
      );
    }

    for (let index = 0; index < portableSegments.length; index += 1) {
      const canonicalPrefix = portableSegments.slice(0, index + 1).join('/');
      const portablePrefix = canonicalPrefix.toLowerCase();
      const previousPrefix = canonicalPrefixesByPortablePath.get(portablePrefix);
      if (previousPrefix !== undefined && previousPrefix !== canonicalPrefix) {
        throw new Error(
          `[release-runtime] archive entry path collision: ${rawPath} conflicts with ${previousPrefix}`,
        );
      }
      canonicalPrefixesByPortablePath.set(portablePrefix, canonicalPrefix);
      if (index < portableSegments.length - 1) {
        // This is also the ordering/TOCTOU answer for symlinks: an entry may never be declared
        // beneath a path the archive already declared as a file OR a symlink, so no write can be
        // redirected through a link this extraction created. The decision is made from archive
        // METADATA before any filesystem work, so there is no window to race.
        const prefixKind = explicitEntryKindsByPortablePath.get(portablePrefix);
        if (prefixKind === 'file' || prefixKind === 'symlink') {
          throw new Error(
            `[release-runtime] archive entry has a ${prefixKind}/directory prefix conflict: ${rawPath} descends from ${canonicalPrefix}`,
          );
        }
        implicitDirectoryPaths.add(portablePrefix);
      }
    }
    if (kind !== 'directory' && implicitDirectoryPaths.has(collisionKey)) {
      throw new Error(
        `[release-runtime] archive entry has a ${kind}/directory prefix conflict: ${rawPath} was already used as a directory`,
      );
    }
    explicitEntryPaths.add(collisionKey);
    explicitEntryKindsByPortablePath.set(collisionKey, kind);
    return portablePath;
  };
}

type TarArchiveEntry = Readonly<{
  gid?: number | null;
  linkpath?: string;
  mode?: number | null;
  path: string;
  size?: number;
  type: string;
  uid?: number | null;
}>;

type TarEntryValidator = Readonly<{
  accept: (entry: TarArchiveEntry) => boolean;
  assertValid: () => void;
}>;

type TarLinkPolicy = 'reject' | 'skip' | 'allow-hard-links' | 'allow-symlinks';

function assertArchiveSymlinkSupported(path: string, byteLength: number): void {
  // Windows needs privilege and an explicit file/directory link type. Refuse
  // consistently rather than publishing a runtime with missing links.
  if (process.platform === 'win32') {
    throw new Error(`[release-runtime] archive symlink entries are not supported on Windows (${path})`);
  }
  if (byteLength > MAX_SYMLINK_TARGET_BYTES) {
    throw new Error(`[release-runtime] archive symlink target exceeds its length limit (${path})`);
  }
}

function createTarEntryValidator(
  linkPolicy: TarLinkPolicy,
  budget: ArchiveBudget,
  allowedEntryRoots?: readonly string[],
  onFailure?: (error: Error) => void,
  filterEntry?: (entry: InspectedTarArchiveEntry) => boolean,
  symlinkTargetsByPath?: Map<string, string>,
): TarEntryValidator {
  const validatePath = createArchiveEntryValidator(allowedEntryRoots);
  const acceptedFilePaths = new Set<string>();
  let firstError: Error | null = null;
  return {
    accept: (entry) => {
      try {
        if (entry.type === 'Directory') {
          budget.account('directory', 0);
          const path = validatePath(entry.path, 'directory');
          if (path !== null) {
            return filterEntry?.({
              path,
              kind: 'directory',
              mode: entry.mode ?? null,
              uid: entry.uid ?? null,
              gid: entry.gid ?? null,
            }) ?? true;
          }
          return true;
        }
        if (entry.type === 'File' || entry.type === 'OldFile' || entry.type === 'ContiguousFile') {
          budget.account('file', entry.size ?? Number.NaN);
          const path = validatePath(entry.path, 'file');
          if (path !== null) {
            acceptedFilePaths.add(path);
            return filterEntry?.({
              path,
              kind: 'file',
              mode: entry.mode ?? null,
              uid: entry.uid ?? null,
              gid: entry.gid ?? null,
            }) ?? true;
          }
          return true;
        }
        if (linkPolicy === 'allow-hard-links' && entry.type === 'Link') {
          // Some published archives (pnpm's Linux tarball) store identical files as
          // hardlinks, and the linked files are load-bearing. Extraction runs with
          // preservePaths, so the target is validated here: it must be a regular file
          // this archive already extracted, which keeps the link inside the staging tree.
          const target = normalizeArchiveEntryPath(entry.linkpath ?? '', 'file');
          if (target === null || !acceptedFilePaths.has(target)) {
            throw new Error(
              `[release-runtime] archive hardlink target is not an earlier regular file: ${entry.path} -> ${entry.linkpath ?? ''}`,
            );
          }
          budget.account('file', 0);
          const path = validatePath(entry.path, 'file');
          if (path === null) {
            throw new Error(`[release-runtime] archive hardlink has an empty path: ${entry.path}`);
          }
          acceptedFilePaths.add(path);
          return filterEntry?.({
            path,
            kind: 'file',
            mode: entry.mode ?? null,
            uid: entry.uid ?? null,
            gid: entry.gid ?? null,
          }) ?? true;
        }
        if (symlinkTargetsByPath && entry.type === 'SymbolicLink') {
          const target = entry.linkpath ?? '';
          const byteLength = Buffer.byteLength(target, 'utf8');
          assertArchiveSymlinkSupported(entry.path, byteLength);
          budget.account('file', byteLength);
          const path = validatePath(entry.path, 'symlink');
          if (path !== null) symlinkTargetsByPath.set(path, target);
          // node-tar only writes directories and files under this policy.
          return false;
        }
        if (linkPolicy === 'skip' && (entry.type === 'SymbolicLink' || entry.type === 'Link')) {
          budget.account('file', 0);
          validatePath(entry.path, 'file');
          return false;
        }
        throw new Error(`[release-runtime] archive entry type is not supported: ${entry.type} (${entry.path})`);
      } catch (error) {
        firstError ??= error instanceof Error ? error : new Error(String(error));
        onFailure?.(firstError);
        return false;
      }
    },
    assertValid: () => {
      if (firstError) throw firstError;
    },
  };
}

export async function inspectTarArchiveEntries(params: Readonly<{
  archivePath: string;
  limits?: Partial<ArchiveExtractionLimits>;
  signal?: AbortSignal;
}>): Promise<readonly InspectedTarArchiveEntry[]> {
  const limits = mergeArchiveExtractionLimits(params.limits);
  const { archiveFile, archiveBytes } = await openArchiveSource(params.archivePath, limits);
  let abortContext: ArchiveAbortContext;
  try {
    abortContext = createArchiveAbortContext({
      externalSignal: params.signal,
      timeoutMs: limits.timeoutMs,
    });
  } catch (error) {
    await archiveFile.close().catch(() => undefined);
    throw error;
  }
  const entries: InspectedTarArchiveEntry[] = [];
  const budget = createArchiveBudget({ archiveBytes, limits });
  const validateEntry = createTarEntryValidator(
    'reject',
    budget,
    undefined,
    abortContext.abort,
    (entry) => {
      entries.push(entry);
      return true;
    },
  );
  try {
    const signature = Buffer.alloc(2);
    const { bytesRead } = await archiveFile.read(signature, 0, signature.length, 0);
    const source = createOpenArchiveRangeStream(archiveFile, 0, archiveBytes);
    const inputStreams: TarDecompressionStreams = bytesRead === 2 && signature[0] === 0x1f && signature[1] === 0x8b
      ? await createTarDecompressionStreams(source, 'gzip')
      : [source];
    const tarMod = await import('tar');
    await pipelineTarInput(
      inputStreams,
      (chunks) => consumeTarInput(chunks, limits, (tarOptions) => tarMod.list({
        ...tarOptions,
        filter: (_path, entry) => {
          abortContext.throwIfAborted();
          return validateEntry.accept(entry);
        },
        strict: true,
      })),
      abortContext.signal,
    );
    abortContext.throwIfAborted();
    validateEntry.assertValid();
    return entries;
  } catch (error) {
    abortContext.throwIfAborted();
    validateEntry.assertValid();
    throw error;
  } finally {
    abortContext.dispose();
    await archiveFile.close().catch(() => undefined);
  }
}

type ZipArchiveEntry = Readonly<{
  compressedSize: number;
  compressionMethod: number;
  crc32: number;
  decodedRawFileName: string;
  externalFileAttributes: number;
  fileName: string;
  generalPurposeBitFlag: number;
  rawFileName: Buffer;
  relativeOffsetOfLocalHeader: number;
  uncompressedSize: number;
  usesZip64DataDescriptor: boolean;
  versionMadeBy: number;
}>;

type ValidatedZipArchiveEntry = ZipArchiveEntry & Readonly<{
  kind: ArchiveEntryPathKind;
  mode: number;
  path: string | null;
}>;

export type ClosedZipArchiveEntry = Readonly<{
  kind: 'directory' | 'file' | 'symlink';
  mode: number;
  path: string;
  sizeBytes: number;
}>;

export type InspectedZipArchiveEntry = ClosedZipArchiveEntry & Readonly<{
  compressedSizeBytes: number;
  compressionMethod: number;
  crc32: number;
}>;

export type ClosedZipArchiveLayout = Readonly<{
  archiveSizeBytes: number;
  entries: readonly ClosedZipArchiveEntry[];
}>;

function createOpenFileZipReader(yauzlMod: typeof yauzl, archiveFile: FileHandle): yauzl.RandomAccessReader {
  class OpenFileZipReader extends yauzlMod.RandomAccessReader {
    readonly #archiveFile: FileHandle;

    constructor(file: FileHandle) {
      super();
      this.#archiveFile = file;
    }

    _readStreamForRange(start: number, end: number) {
      return createOpenArchiveRangeStream(this.#archiveFile, start, end);
    }
  }
  return new OpenFileZipReader(archiveFile);
}

const CRC32_TABLE = Uint32Array.from({ length: 256 }, (_, index) => {
  let value = index;
  for (let bit = 0; bit < 8; bit += 1) {
    value = (value & 1) !== 0
      ? 0xedb88320 ^ (value >>> 1)
      : value >>> 1;
  }
  return value >>> 0;
});

function updateCrc32(previousChecksum: number, chunk: Buffer): number {
  let checksum = (previousChecksum ^ 0xffffffff) >>> 0;
  for (const byte of chunk) {
    checksum = (CRC32_TABLE[(checksum ^ byte) & 0xff]! ^ (checksum >>> 8)) >>> 0;
  }
  return (checksum ^ 0xffffffff) >>> 0;
}

const CP437_CHARACTERS = Array.from(
  '\u0000☺☻♥♦♣♠•◘○◙♂♀♪♫☼►◄↕‼¶§▬↨↑↓→←∟↔▲▼ !"#$%&\'()*+,-./0123456789:;<=>?@ABCDEFGHIJKLMNOPQRSTUVWXYZ[\\]^_`abcdefghijklmnopqrstuvwxyz{|}~⌂ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»░▒▓│┤╡╢╖╕╣║╗╝╜╛┐└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■ ',
);
const UTF8_DECODER = new TextDecoder('utf-8', { fatal: true });

type RawYauzlEntry = Omit<yauzl.Entry, 'fileName'> & Readonly<{
  fileName: Buffer;
}>;

type ZipExtraField = Readonly<{
  data: Buffer;
  id: number;
}>;

function decodeZipUnicodePath(params: Readonly<{
  extraFields: readonly ZipExtraField[];
  headerName: 'central' | 'local';
  rawFileName: Buffer;
}>): string | null {
  let unicodeFileName: string | null = null;
  for (const field of params.extraFields) {
    if (
      field.id !== 0x7075
      || field.data.byteLength < 6
      || field.data.readUInt8(0) !== 1
      || field.data.readUInt32LE(1) !== updateCrc32(0, params.rawFileName)
    ) {
      continue;
    }
    let decodedName: string;
    try {
      decodedName = UTF8_DECODER.decode(field.data.subarray(5));
    } catch {
      throw new Error(
        `[release-runtime] ZIP ${params.headerName} Unicode path extra field is not valid UTF-8`,
      );
    }
    if (unicodeFileName !== null && unicodeFileName !== decodedName) {
      throw new Error(
        `[release-runtime] ZIP ${params.headerName} header has conflicting Unicode path extra fields`,
      );
    }
    unicodeFileName = decodedName;
  }
  return unicodeFileName;
}

function decodeZipEntryFileName(entry: RawYauzlEntry): ZipArchiveEntry {
  const rawFileName = Buffer.from(entry.fileName);
  let fileName: string;
  if ((entry.generalPurposeBitFlag & 0x800) !== 0) {
    try {
      fileName = UTF8_DECODER.decode(rawFileName);
    } catch {
      throw new Error('[release-runtime] ZIP entry filename is not valid UTF-8');
    }
  } else {
    fileName = Array.from(rawFileName, (byte) => CP437_CHARACTERS[byte]!).join('');
  }
  const decodedRawFileName = fileName;

  const unicodeFileName = decodeZipUnicodePath({
    extraFields: entry.extraFields,
    headerName: 'central',
    rawFileName,
  });
  if (
    unicodeFileName !== null
    && (entry.generalPurposeBitFlag & 0x800) !== 0
    && unicodeFileName !== decodedRawFileName
  ) {
    throw new Error(
      '[release-runtime] ZIP central Unicode path extra field conflicts with its UTF-8 filename',
    );
  }
  if (unicodeFileName !== null) fileName = unicodeFileName;

  return {
    compressedSize: entry.compressedSize,
    compressionMethod: entry.compressionMethod,
    crc32: entry.crc32,
    decodedRawFileName,
    externalFileAttributes: entry.externalFileAttributes,
    fileName,
    generalPurposeBitFlag: entry.generalPurposeBitFlag,
    rawFileName,
    relativeOffsetOfLocalHeader: entry.relativeOffsetOfLocalHeader,
    uncompressedSize: entry.uncompressedSize,
    usesZip64DataDescriptor: (
      (entry.generalPurposeBitFlag & 0x8) !== 0
      && entry.extraFields.some((field) => field.id === 0x0001)
    ),
    versionMadeBy: entry.versionMadeBy,
  };
}

function createZipEntryValidator(params: Readonly<{
  allowedEntryRoots?: readonly string[];
  abortContext: ArchiveAbortContext;
  budget?: ArchiveBudget;
  zipLinkPolicy?: 'reject';
}>): (entry: ZipArchiveEntry) => ValidatedZipArchiveEntry {
  const validatePath = createArchiveEntryValidator(params.allowedEntryRoots);
  return (entry) => {
    params.abortContext.throwIfAborted();
    if ((entry.generalPurposeBitFlag & 0x1) !== 0) {
      throw new Error(`[release-runtime] encrypted archive entries are not supported (${entry.fileName})`);
    }
    if (entry.compressionMethod !== 0 && entry.compressionMethod !== 8) {
      throw new Error(
        `[release-runtime] ZIP compression method is not supported: ${entry.compressionMethod} (${entry.fileName})`,
      );
    }
    if (
      !Number.isSafeInteger(entry.compressedSize)
      || entry.compressedSize < 0
      || !Number.isSafeInteger(entry.uncompressedSize)
      || entry.uncompressedSize < 0
      || !Number.isSafeInteger(entry.relativeOffsetOfLocalHeader)
      || entry.relativeOffsetOfLocalHeader < 0
    ) {
      throw new Error(`[release-runtime] archive entry has invalid ZIP offsets (${entry.fileName})`);
    }
    if (entry.compressionMethod === 0 && entry.compressedSize !== entry.uncompressedSize) {
      throw new Error(`[release-runtime] stored ZIP entry has inconsistent sizes (${entry.fileName})`);
    }
    const unixMode = (entry.externalFileAttributes >>> 16) & 0xffff;
    const unixFileType = unixMode & 0o170000;
    const madeBy = entry.versionMadeBy >>> 8;
    const isDirectory = entry.fileName.endsWith('/')
      || unixFileType === 0o040000
      || (madeBy === 0 && entry.externalFileAttributes === 16);
    if (unixFileType === 0o120000) {
      if (params.zipLinkPolicy === 'reject') {
        throw new Error(`[release-runtime] archive symlink entries are forbidden (${entry.fileName})`);
      }
      if (isDirectory) {
        throw new Error(
          `[release-runtime] archive symlink entry also declares a directory (${entry.fileName})`,
        );
      }
      assertArchiveSymlinkSupported(entry.fileName, entry.uncompressedSize);
      // A symlink takes a name and an inode exactly like a file, and its target string is its
      // expanded payload, so it is accounted as one rather than as a free directory.
      params.budget?.account('file', entry.uncompressedSize);
      return {
        ...entry,
        kind: 'symlink',
        mode: unixMode & 0o777,
        path: validatePath(entry.fileName, 'symlink'),
      };
    }
    if (unixFileType !== 0 && unixFileType !== 0o040000 && unixFileType !== 0o100000) {
      throw new Error(`[release-runtime] archive entry type is not supported: special file, device, FIFO or socket (${entry.fileName})`);
    }
    const kind = isDirectory ? 'directory' : 'file';
    params.budget?.account(kind, isDirectory ? 0 : entry.uncompressedSize);
    return {
      ...entry,
      kind,
      mode: unixMode & 0o777,
      path: validatePath(entry.fileName, kind),
    };
  };
}

async function openArchiveSource(archivePath: string, limits: ArchiveExtractionLimits): Promise<{
  archiveFile: FileHandle;
  archiveBytes: number;
}> {
  const sourceStats = await lstat(archivePath).catch((error: unknown) => {
    throw new Error('[release-runtime] archive source is unavailable', {
      cause: error instanceof Error ? error : undefined,
    });
  });
  if (!sourceStats.isFile() || sourceStats.isSymbolicLink()) {
    throw new Error('[release-runtime] archive source must be a regular file');
  }
  const noFollow = process.platform === 'win32' ? 0 : constants.O_NOFOLLOW;
  const archiveFile = await open(archivePath, constants.O_RDONLY | noFollow);
  try {
    const openedStats = await archiveFile.stat();
    if (
      !openedStats.isFile()
      || openedStats.size < 1
      || openedStats.dev !== sourceStats.dev
      || openedStats.ino !== sourceStats.ino
    ) {
      throw new Error('[release-runtime] archive source changed before it could be opened safely');
    }
    if (openedStats.size > limits.maxArchiveBytes) {
      throw new Error('[release-runtime] archive exceeds compressed-byte limit');
    }
    return { archiveFile, archiveBytes: openedStats.size };
  } catch (error) {
    await archiveFile.close().catch(() => undefined);
    throw error;
  }
}

async function assertEmptyExtractionDestination(extractDir: string): Promise<boolean> {
  const destinationStats = await lstat(extractDir).catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException | null)?.code === 'ENOENT') return null;
    throw error;
  });
  if (!destinationStats) return false;
  if (!destinationStats.isDirectory() || destinationStats.isSymbolicLink()) {
    throw new Error('[release-runtime] archive extraction destination must be an empty directory');
  }
  if ((await readdir(extractDir)).length !== 0) {
    throw new Error('[release-runtime] archive extraction destination must be empty');
  }
  return true;
}

async function publishStagedExtraction(params: Readonly<{
  destinationExisted: boolean;
  extractDir: string;
  stagingDir: string;
}>): Promise<void> {
  if (params.destinationExisted) {
    await rmdir(params.extractDir).catch((error: unknown) => {
      if ((error as NodeJS.ErrnoException | null)?.code !== 'ENOENT') throw error;
    });
  }
  await rename(params.stagingDir, params.extractDir);
}

async function extractTarArchiveToDirectory(params: Readonly<{
  abortContext: ArchiveAbortContext;
  allowedEntryRoots?: readonly string[];
  archiveBytes: number;
  archiveFile: FileHandle;
  extractDir: string;
  compression: TarArchiveCompression;
  limits: ArchiveExtractionLimits;
  linkPolicy: TarLinkPolicy;
  selectedFiles?: ReadonlySet<string>;
}>): Promise<void> {
  const budget = createArchiveBudget({
    archiveBytes: params.archiveBytes,
    limits: params.limits,
  });
  const symlinkTargetsByPath = params.linkPolicy === 'allow-symlinks' ? new Map<string, string>() : undefined;
  const { selectedFiles } = params;
  const validateEntry = createTarEntryValidator(
    params.linkPolicy,
    budget,
    params.allowedEntryRoots,
    params.abortContext.abort,
    selectedFiles && ((entry) => entry.kind === 'file' && selectedFiles.has(entry.path)),
    symlinkTargetsByPath,
  );
  const source = createOpenArchiveRangeStream(params.archiveFile, 0, params.archiveBytes);
  try {
    const decompressionStreams = await createTarDecompressionStreams(source, params.compression);
    const tarMod = await import('tar');
    await pipelineTarInput(
      decompressionStreams,
      (chunks) => consumeTarInput(chunks, params.limits, (tarOptions) => tarMod.extract({
        ...tarOptions,
        cwd: params.extractDir,
        filter: (_path, entry) => {
          params.abortContext.throwIfAborted();
          return validateEntry.accept(entry);
        },
        // Every accepted entry passed the validator above and extraction
        // targets a fresh staging tree. Symlinks are written separately.
        preservePaths: true,
        preserveOwner: false,
        strict: true,
      })),
      params.abortContext.signal,
    );
    params.abortContext.throwIfAborted();
    validateEntry.assertValid();
  } catch (error) {
    params.abortContext.throwIfAborted();
    validateEntry.assertValid();
    throw error;
  } finally {
    // tar.extract joins pending filesystem work before settling. Stop the
    // original compressed source even when a Web decoder keeps it open.
    source.destroy();
  }
  if (!symlinkTargetsByPath) return;
  assertArchiveSymlinkTargetsAreContained(symlinkTargetsByPath);
  for (const [path, target] of symlinkTargetsByPath) {
    params.abortContext.throwIfAborted();
    const outputPath = join(params.extractDir, path);
    await mkdir(dirname(outputPath), { recursive: true });
    await symlink(target, outputPath);
  }
}

async function readValidatedZipEntries(params: Readonly<{
  abortContext: ArchiveAbortContext;
  archiveBytes: number;
  archiveFile: FileHandle;
  validateEntry: (entry: ZipArchiveEntry) => ValidatedZipArchiveEntry;
  maxEntries?: number;
}>): Promise<readonly ValidatedZipArchiveEntry[]> {
  // Split ESM bundles expose yauzl's CommonJS exports through the default export.
  const { default: yauzlMod } = await import('yauzl');
  const entries: ValidatedZipArchiveEntry[] = [];
  await new Promise<void>((resolvePromise, rejectPromise) => {
    let zipFile: yauzl.ZipFile | null = null;
    let openCompleted = false;
    let settlementRequested = false;
    let settlementError: unknown;
    let completed = false;
    const complete = () => {
      if (completed) return;
      completed = true;
      if (settlementError === undefined) {
        resolvePromise();
      } else {
        rejectPromise(settlementError);
      }
    };
    const closeThenComplete = () => {
      if (zipFile?.isOpen) {
        zipFile.once('close', complete);
        zipFile.close();
        return;
      }
      complete();
    };
    const settle = (error?: unknown) => {
      if (settlementRequested) return;
      settlementRequested = true;
      settlementError = error;
      params.abortContext.signal.removeEventListener('abort', onAbort);
      if (openCompleted) closeThenComplete();
    };
    const onAbort = () => settle(params.abortContext.signal.reason);
    params.abortContext.signal.addEventListener('abort', onAbort, { once: true });

    yauzlMod.fromRandomAccessReader(
      createOpenFileZipReader(yauzlMod, params.archiveFile),
      params.archiveBytes,
      {
        autoClose: false,
        decodeStrings: false,
        lazyEntries: true,
        strictFileNames: false,
        validateEntrySizes: true,
      },
      (openError, openedZipFile) => {
        openCompleted = true;
        if (openError) {
          settle(openError);
          closeThenComplete();
          return;
        }
        zipFile = openedZipFile;
        if (settlementRequested) {
          closeThenComplete();
          return;
        }
        zipFile.once('error', settle);
        zipFile.on('entry', (entry: yauzl.Entry) => {
          try {
            if (params.maxEntries !== undefined && entries.length >= params.maxEntries) {
              throw new Error('[release-runtime] ZIP archive contains more entries than its closed layout permits');
            }
            entries.push(params.validateEntry(
              decodeZipEntryFileName(entry as unknown as RawYauzlEntry),
            ));
            zipFile?.readEntry();
          } catch (error) {
            settle(error);
          }
        });
        zipFile.once('end', () => settle());
        zipFile.readEntry();
      },
    );
  });
  params.abortContext.throwIfAborted();
  return entries;
}

function projectInspectedZipEntry(entry: ValidatedZipArchiveEntry): InspectedZipArchiveEntry | null {
  if (entry.path === null) return null;
  return {
    compressedSizeBytes: entry.compressedSize,
    compressionMethod: entry.compressionMethod,
    crc32: entry.crc32,
    kind: entry.kind,
    mode: entry.mode,
    path: entry.path,
    sizeBytes: entry.uncompressedSize,
  };
}

function assertClosedZipEntriesMatch(
  actual: readonly ValidatedZipArchiveEntry[],
  expected: readonly ClosedZipArchiveEntry[],
): void {
  const projected = actual.flatMap((entry) => {
    const value = projectInspectedZipEntry(entry);
    return value === null ? [] : [value];
  });
  if (projected.length !== expected.length) {
    throw new Error('[release-runtime] ZIP archive does not match its closed entry census');
  }
  for (let index = 0; index < projected.length; index += 1) {
    const left = projected[index]!;
    const right = expected[index]!;
    if (
      left.path !== right.path
      || left.kind !== right.kind
      || left.mode !== right.mode
      || left.sizeBytes !== right.sizeBytes
    ) {
      throw new Error('[release-runtime] ZIP archive does not match its closed entry census');
    }
  }
}

/**
 * Validates the central-directory and matching local-header census for a caller whose product
 * contract already fixes the exact entry count and allowed roots. It does not decompress payloads;
 * the returned finite facts must be passed back as `closedZipLayout` so the ordinary extractor
 * retains CRC, size, range, path, mode, link, and publication checks without generic magic caps.
 */
export async function inspectClosedZipArchiveEntries(params: Readonly<{
  allowedEntryRoots?: readonly string[];
  archivePath: string;
  archiveSizeBytes: number;
  expectedEntryCount: number;
  signal?: AbortSignal;
}>): Promise<readonly InspectedZipArchiveEntry[]> {
  if (!Number.isSafeInteger(params.archiveSizeBytes) || params.archiveSizeBytes < 1) {
    throw new Error('[release-runtime] closed ZIP archive size must be a positive safe integer');
  }
  if (!Number.isSafeInteger(params.expectedEntryCount) || params.expectedEntryCount < 1) {
    throw new Error('[release-runtime] closed ZIP entry count must be a positive safe integer');
  }
  const limits = mergeArchiveExtractionLimits({ maxArchiveBytes: params.archiveSizeBytes });
  const { archiveFile, archiveBytes } = await openArchiveSource(params.archivePath, limits);
  if (archiveBytes !== params.archiveSizeBytes) {
    await archiveFile.close().catch(() => undefined);
    throw new Error('[release-runtime] ZIP archive size does not match its authenticated size');
  }
  let abortContext: ArchiveAbortContext;
  try {
    abortContext = createArchiveAbortContext({
      externalSignal: params.signal,
      timeoutMs: null,
    });
  } catch (error) {
    await archiveFile.close().catch(() => undefined);
    throw error;
  }
  try {
    const validateEntry = createZipEntryValidator({
      allowedEntryRoots: params.allowedEntryRoots,
      abortContext,
    });
    const entries = await readValidatedZipEntries({
      abortContext,
      archiveBytes,
      archiveFile,
      maxEntries: params.expectedEntryCount,
      validateEntry,
    });
    if (entries.length !== params.expectedEntryCount) {
      throw new Error('[release-runtime] ZIP archive entry count does not match its closed layout');
    }
    const centralDirectory = await readZipCentralDirectory({ abortContext, archiveBytes, archiveFile });
    const ranges: Array<ValidatedZipEntryRange & Readonly<{ fileName: string }>> = [];
    for (const entry of entries) {
      ranges.push({
        ...(await readZipEntryDataOffset({
          abortContext,
          archiveBytes,
          archiveFile,
          centralDirectoryOffset: centralDirectory.offset,
          entry,
        })),
        fileName: entry.fileName,
      });
    }
    ranges.sort((left, right) => left.rangeStart - right.rangeStart);
    for (let index = 1; index < ranges.length; index += 1) {
      if (ranges[index]!.rangeStart < ranges[index - 1]!.rangeEnd) {
        throw new Error('[release-runtime] ZIP local header and payload ranges overlap');
      }
    }
    return entries.flatMap((entry) => {
      const projected = projectInspectedZipEntry(entry);
      return projected === null ? [] : [projected];
    });
  } finally {
    abortContext.dispose();
    await archiveFile.close().catch(() => undefined);
  }
}

function deriveClosedZipArchiveLimits(layout: ClosedZipArchiveLayout): ArchiveExtractionLimits {
  if (!Number.isSafeInteger(layout.archiveSizeBytes) || layout.archiveSizeBytes < 1 || layout.entries.length < 1) {
    throw new Error('[release-runtime] closed ZIP layout is invalid');
  }
  let fileCount = 0;
  let maxFileBytes = 0;
  let expandedBytes = 0;
  for (const entry of layout.entries) {
    if (!Number.isSafeInteger(entry.sizeBytes) || entry.sizeBytes < 0) {
      throw new Error('[release-runtime] closed ZIP entry size is invalid');
    }
    if (entry.kind !== 'directory') {
      fileCount += 1;
      maxFileBytes = Math.max(maxFileBytes, entry.sizeBytes);
      expandedBytes += entry.sizeBytes;
      if (!Number.isSafeInteger(expandedBytes)) {
        throw new Error('[release-runtime] closed ZIP expanded size is invalid');
      }
    }
  }
  return {
    maxArchiveBytes: layout.archiveSizeBytes,
    maxEntries: layout.entries.length,
    maxFiles: fileCount,
    maxFileBytes,
    maxExpandedBytes: expandedBytes,
    maxCompressionRatio: Math.max(1, Math.ceil(expandedBytes / layout.archiveSizeBytes)),
    timeoutMs: DEFAULT_ARCHIVE_EXTRACTION_LIMITS.timeoutMs,
  };
}

type ZipCentralDirectory = Readonly<{
  offset: number;
  size: number;
}>;

type ValidatedZipEntryRange = Readonly<{
  dataOffset: number;
  rangeEnd: number;
  rangeStart: number;
}>;

async function readZipArchiveBytes(params: Readonly<{
  abortContext: ArchiveAbortContext;
  archiveBytes: number;
  archiveFile: Awaited<ReturnType<typeof open>>;
  byteLength: number;
  position: number;
}>): Promise<Buffer> {
  const end = params.position + params.byteLength;
  if (
    !Number.isSafeInteger(params.position)
    || params.position < 0
    || !Number.isSafeInteger(end)
    || end > params.archiveBytes
  ) {
    throw new Error('[release-runtime] ZIP structure is outside the archive payload');
  }

  const buffer = Buffer.alloc(params.byteLength);
  let bytesRead = 0;
  while (bytesRead < buffer.byteLength) {
    params.abortContext.throwIfAborted();
    const readResult = await params.archiveFile.read(
      buffer,
      bytesRead,
      buffer.byteLength - bytesRead,
      params.position + bytesRead,
    );
    params.abortContext.throwIfAborted();
    if (readResult.bytesRead === 0) break;
    bytesRead += readResult.bytesRead;
  }
  if (bytesRead !== buffer.byteLength) {
    throw new Error('[release-runtime] ZIP structure is truncated');
  }
  return buffer;
}

function readSafeZipUInt64(buffer: Buffer, offset: number, description: string): number {
  const value = buffer.readBigUInt64LE(offset);
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new Error(`[release-runtime] ZIP ${description} exceeds the supported numeric range`);
  }
  return Number(value);
}

async function readZipCentralDirectory(params: Readonly<{
  abortContext: ArchiveAbortContext;
  archiveBytes: number;
  archiveFile: Awaited<ReturnType<typeof open>>;
}>): Promise<ZipCentralDirectory> {
  const minimumEndRecordBytes = 22;
  if (params.archiveBytes < minimumEndRecordBytes) {
    throw new Error('[release-runtime] ZIP end record is missing');
  }
  const tailByteLength = Math.min(params.archiveBytes, minimumEndRecordBytes + 0xffff);
  const tailPosition = params.archiveBytes - tailByteLength;
  const tail = await readZipArchiveBytes({
    ...params,
    byteLength: tailByteLength,
    position: tailPosition,
  });
  let endRecordOffset = -1;
  for (let offset = tail.byteLength - minimumEndRecordBytes; offset >= 0; offset -= 1) {
    if (
      tail.readUInt32LE(offset) === 0x06054b50
      && offset + minimumEndRecordBytes + tail.readUInt16LE(offset + 20) === tail.byteLength
    ) {
      endRecordOffset = offset;
      break;
    }
  }
  if (endRecordOffset < 0) {
    throw new Error('[release-runtime] ZIP end record is missing or malformed');
  }
  if (
    tail.readUInt16LE(endRecordOffset + 4) !== 0
    || tail.readUInt16LE(endRecordOffset + 6) !== 0
  ) {
    throw new Error('[release-runtime] multi-disk ZIP archives are not supported');
  }

  const absoluteEndRecordOffset = tailPosition + endRecordOffset;
  let size = tail.readUInt32LE(endRecordOffset + 12);
  let offset = tail.readUInt32LE(endRecordOffset + 16);
  let metadataStart = absoluteEndRecordOffset;
  if (size === 0xffffffff || offset === 0xffffffff) {
    const locatorPosition = absoluteEndRecordOffset - 20;
    const locator = await readZipArchiveBytes({
      ...params,
      byteLength: 20,
      position: locatorPosition,
    });
    if (
      locator.readUInt32LE(0) !== 0x07064b50
      || locator.readUInt32LE(4) !== 0
      || locator.readUInt32LE(16) !== 1
    ) {
      throw new Error('[release-runtime] ZIP64 end locator is missing or unsupported');
    }
    const zip64EndRecordOffset = readSafeZipUInt64(locator, 8, 'ZIP64 end-record offset');
    const zip64EndRecord = await readZipArchiveBytes({
      ...params,
      byteLength: 56,
      position: zip64EndRecordOffset,
    });
    if (
      zip64EndRecord.readUInt32LE(0) !== 0x06064b50
      || zip64EndRecord.readUInt32LE(16) !== 0
      || zip64EndRecord.readUInt32LE(20) !== 0
    ) {
      throw new Error('[release-runtime] ZIP64 end record is missing or unsupported');
    }
    size = readSafeZipUInt64(zip64EndRecord, 40, 'central-directory size');
    offset = readSafeZipUInt64(zip64EndRecord, 48, 'central-directory offset');
    metadataStart = zip64EndRecordOffset;
  }

  const centralDirectoryEnd = offset + size;
  if (
    !Number.isSafeInteger(centralDirectoryEnd)
    || offset < 0
    || centralDirectoryEnd > metadataStart
  ) {
    throw new Error('[release-runtime] ZIP central directory is outside its declared range');
  }
  return { offset, size };
}

function parseZipExtraFields(buffer: Buffer, headerName: 'central' | 'local'): readonly ZipExtraField[] {
  const fields: ZipExtraField[] = [];
  let offset = 0;
  while (offset < buffer.byteLength) {
    if (offset + 4 > buffer.byteLength) {
      throw new Error(`[release-runtime] ZIP ${headerName} extra field is malformed`);
    }
    const fieldSize = buffer.readUInt16LE(offset + 2);
    const fieldEnd = offset + 4 + fieldSize;
    if (fieldEnd > buffer.byteLength) {
      throw new Error(`[release-runtime] ZIP ${headerName} extra field is malformed`);
    }
    fields.push({
      data: buffer.subarray(offset + 4, fieldEnd),
      id: buffer.readUInt16LE(offset),
    });
    offset = fieldEnd;
  }
  return fields;
}

function readLocalZipSizes(params: Readonly<{
  compressedSize: number;
  extraFields: readonly ZipExtraField[];
  uncompressedSize: number;
}>): Readonly<{ compressedSize: number; uncompressedSize: number }> {
  let compressedSize = params.compressedSize;
  let uncompressedSize = params.uncompressedSize;
  if (compressedSize !== 0xffffffff && uncompressedSize !== 0xffffffff) {
    return { compressedSize, uncompressedSize };
  }

  const zip64Data = params.extraFields.find((field) => field.id === 0x0001)?.data ?? null;
  if (!zip64Data) {
    throw new Error('[release-runtime] ZIP local header is missing ZIP64 sizes');
  }

  let zip64Offset = 0;
  if (uncompressedSize === 0xffffffff) {
    if (zip64Offset + 8 > zip64Data.byteLength) {
      throw new Error('[release-runtime] ZIP local header is missing its ZIP64 uncompressed size');
    }
    uncompressedSize = readSafeZipUInt64(zip64Data, zip64Offset, 'local uncompressed size');
    zip64Offset += 8;
  }
  if (compressedSize === 0xffffffff) {
    if (zip64Offset + 8 > zip64Data.byteLength) {
      throw new Error('[release-runtime] ZIP local header is missing its ZIP64 compressed size');
    }
    compressedSize = readSafeZipUInt64(zip64Data, zip64Offset, 'local compressed size');
  }
  return { compressedSize, uncompressedSize };
}

function readZipDataDescriptorSize(params: Readonly<{
  descriptor: Buffer;
  entry: ValidatedZipArchiveEntry;
}>): number {
  const candidates: number[] = [];
  const hasSignature = (
    params.descriptor.byteLength >= 4
    && params.descriptor.readUInt32LE(0) === 0x08074b50
  );
  const signatureVariants = hasSignature ? [true, false] : [false];
  const sizeVariants: readonly (4 | 8)[] = params.entry.usesZip64DataDescriptor ? [8] : [4];

  for (const signed of signatureVariants) {
    for (const sizeBytes of sizeVariants) {
      const valueOffset = signed ? 4 : 0;
      const byteLength = valueOffset + 4 + (2 * sizeBytes);
      if (byteLength > params.descriptor.byteLength) continue;
      const checksum = params.descriptor.readUInt32LE(valueOffset);
      const compressedSize = sizeBytes === 4
        ? params.descriptor.readUInt32LE(valueOffset + 4)
        : readSafeZipUInt64(params.descriptor, valueOffset + 4, 'descriptor compressed size');
      const uncompressedSize = sizeBytes === 4
        ? params.descriptor.readUInt32LE(valueOffset + 8)
        : readSafeZipUInt64(
            params.descriptor,
            valueOffset + 4 + sizeBytes,
            'descriptor uncompressed size',
          );
      if (
        checksum === params.entry.crc32
        && compressedSize === params.entry.compressedSize
        && uncompressedSize === params.entry.uncompressedSize
      ) {
        candidates.push(byteLength);
      }
    }
  }

  if (candidates.length === 0) {
    throw new Error(
      `[release-runtime] ZIP data descriptor is missing or conflicts with the central header (${params.entry.fileName})`,
    );
  }
  return candidates[0]!;
}

async function readZipEntryDataOffset(params: Readonly<{
  abortContext: ArchiveAbortContext;
  archiveBytes: number;
  archiveFile: Awaited<ReturnType<typeof open>>;
  centralDirectoryOffset: number;
  entry: ValidatedZipArchiveEntry;
}>): Promise<ValidatedZipEntryRange> {
  const localHeader = await readZipArchiveBytes({
    ...params,
    byteLength: 30,
    position: params.entry.relativeOffsetOfLocalHeader,
  });
  if (
    localHeader.readUInt32LE(0) !== 0x04034b50
  ) {
    throw new Error(`[release-runtime] archive entry has an invalid ZIP local header (${params.entry.fileName})`);
  }

  const localFlags = localHeader.readUInt16LE(6);
  const localCompressionMethod = localHeader.readUInt16LE(8);
  if (
    localFlags !== params.entry.generalPurposeBitFlag
    || localCompressionMethod !== params.entry.compressionMethod
  ) {
    throw new Error(`[release-runtime] ZIP central and local headers disagree (${params.entry.fileName})`);
  }

  const fileNameBytes = localHeader.readUInt16LE(26);
  const extraFieldBytes = localHeader.readUInt16LE(28);
  const localVariableFields = await readZipArchiveBytes({
    ...params,
    byteLength: fileNameBytes + extraFieldBytes,
    position: params.entry.relativeOffsetOfLocalHeader + localHeader.byteLength,
  });
  const localFileName = localVariableFields.subarray(0, fileNameBytes);
  const localExtraField = localVariableFields.subarray(fileNameBytes);
  if (!localFileName.equals(params.entry.rawFileName)) {
    throw new Error(`[release-runtime] ZIP central and local headers disagree (${params.entry.fileName})`);
  }
  const localExtraFields = parseZipExtraFields(localExtraField, 'local');
  const localUnicodeFileName = decodeZipUnicodePath({
    extraFields: localExtraFields,
    headerName: 'local',
    rawFileName: localFileName,
  });
  if (
    localUnicodeFileName !== null
    && (localFlags & 0x800) !== 0
    && localUnicodeFileName !== params.entry.decodedRawFileName
  ) {
    throw new Error(
      `[release-runtime] ZIP local Unicode path extra field conflicts with its UTF-8 filename (${params.entry.fileName})`,
    );
  }
  const localSemanticFileName = localUnicodeFileName ?? params.entry.decodedRawFileName;
  if (params.entry.fileName !== localSemanticFileName) {
    throw new Error(
      `[release-runtime] ZIP central and local Unicode path fields disagree (${params.entry.fileName})`,
    );
  }
  if ((localFlags & 0x8) === 0) {
    const localSizes = readLocalZipSizes({
      compressedSize: localHeader.readUInt32LE(18),
      extraFields: localExtraFields,
      uncompressedSize: localHeader.readUInt32LE(22),
    });
    if (
      localHeader.readUInt32LE(14) !== params.entry.crc32
      || localSizes.compressedSize !== params.entry.compressedSize
      || localSizes.uncompressedSize !== params.entry.uncompressedSize
    ) {
      throw new Error(`[release-runtime] ZIP central and local headers disagree (${params.entry.fileName})`);
    }
  }

  const dataOffset = params.entry.relativeOffsetOfLocalHeader
    + localHeader.byteLength
    + fileNameBytes
    + extraFieldBytes;
  const dataEnd = dataOffset + params.entry.compressedSize;
  if (
    !Number.isSafeInteger(dataOffset)
    || dataOffset < 0
    || !Number.isSafeInteger(dataEnd)
    || dataEnd > params.centralDirectoryOffset
  ) {
    throw new Error(`[release-runtime] archive entry data enters the ZIP central directory (${params.entry.fileName})`);
  }
  let rangeEnd = dataEnd;
  if ((localFlags & 0x8) !== 0) {
    const descriptor = await readZipArchiveBytes({
      ...params,
      byteLength: Math.min(24, params.centralDirectoryOffset - dataEnd),
      position: dataEnd,
    });
    rangeEnd += readZipDataDescriptorSize({
      descriptor,
      entry: params.entry,
    });
    if (rangeEnd > params.centralDirectoryOffset) {
      throw new Error(
        `[release-runtime] ZIP data descriptor enters the central directory (${params.entry.fileName})`,
      );
    }
  }
  return {
    dataOffset,
    rangeEnd,
    rangeStart: params.entry.relativeOffsetOfLocalHeader,
  };
}

function createZipPayloadVerifier(params: Readonly<{
  abortContext: ArchiveAbortContext;
  entry: ValidatedZipArchiveEntry;
}>): Transform {
  let byteLength = 0;
  let checksum = 0;
  return new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      byteLength += chunk.byteLength;
      if (byteLength > params.entry.uncompressedSize) {
        const error = new Error(
          `[release-runtime] ZIP entry expanded beyond its declared size (${params.entry.fileName})`,
        );
        params.abortContext.abort(error);
        callback(error);
        return;
      }
      checksum = updateCrc32(checksum, chunk);
      callback(null, chunk);
    },
    flush(callback) {
      if (byteLength !== params.entry.uncompressedSize) {
        callback(new Error(
          `[release-runtime] ZIP entry size does not match its declaration (${params.entry.fileName})`,
        ));
        return;
      }
      if ((checksum >>> 0) !== (params.entry.crc32 >>> 0)) {
        callback(new Error(
          `[release-runtime] ZIP entry checksum does not match its declaration (${params.entry.fileName})`,
        ));
        return;
      }
      callback();
    },
  });
}

type OffsetValidatedZipArchiveEntry = ValidatedZipArchiveEntry & Readonly<{ dataOffset: number }>;

async function pipeValidatedZipEntryPayload(params: Readonly<{
  abortContext: ArchiveAbortContext;
  archiveFile: FileHandle;
  entry: OffsetValidatedZipArchiveEntry;
  sink: Writable;
}>): Promise<void> {
  const payloadSource = params.entry.compressedSize === 0
    ? Readable.from([])
    : createOpenArchiveRangeStream(
        params.archiveFile,
        params.entry.dataOffset,
        params.entry.dataOffset + params.entry.compressedSize,
      );
  const verifier = createZipPayloadVerifier(params);
  if (params.entry.compressionMethod === 8) {
    const inflater = createInflateRaw();
    await pipeline(
      payloadSource,
      inflater,
      verifier,
      params.sink,
      { signal: params.abortContext.signal },
    );
    if (inflater.bytesWritten !== params.entry.compressedSize) {
      throw new Error(
        `[release-runtime] ZIP deflate stream did not consume its declared compressed span (${params.entry.fileName})`,
      );
    }
    return;
  }
  await pipeline(
    payloadSource,
    verifier,
    params.sink,
    { signal: params.abortContext.signal },
  );
}

/**
 * A ZIP stores a symlink's target as the entry's PAYLOAD, so it is only knowable after the entry
 * offsets are, and it goes through the same size/CRC verifier as any other payload.
 */
async function readValidatedZipSymlinkTarget(params: Readonly<{
  abortContext: ArchiveAbortContext;
  archiveFile: FileHandle;
  entry: OffsetValidatedZipArchiveEntry;
}>): Promise<string> {
  const chunks: Buffer[] = [];
  await pipeValidatedZipEntryPayload({
    ...params,
    sink: new Writable({
      write(chunk: Buffer, _encoding, callback) {
        chunks.push(Buffer.from(chunk));
        callback();
      },
    }),
  });
  params.abortContext.throwIfAborted();
  try {
    return UTF8_DECODER.decode(Buffer.concat(chunks));
  } catch {
    throw new Error(
      `[release-runtime] archive symlink target is not valid UTF-8 (${params.entry.fileName})`,
    );
  }
}

async function extractValidatedZipEntry(params: Readonly<{
  abortContext: ArchiveAbortContext;
  archiveFile: FileHandle;
  entry: OffsetValidatedZipArchiveEntry;
  extractDir: string;
  symlinkTargetsByPath: ReadonlyMap<string, string>;
}>): Promise<void> {
  params.abortContext.throwIfAborted();
  if (params.entry.path === null) return;
  const outputPath = join(params.extractDir, ...params.entry.path.split('/'));
  if (params.entry.kind === 'directory') {
    await mkdir(outputPath, {
      recursive: true,
      mode: params.entry.mode || 0o755,
    });
    await chmod(outputPath, params.entry.mode || 0o755);
    return;
  }

  await mkdir(dirname(outputPath), { recursive: true });
  if (params.entry.kind === 'symlink') {
    const target = params.symlinkTargetsByPath.get(params.entry.path);
    if (target === undefined) {
      throw new Error(
        `[release-runtime] archive symlink target was not resolved (${params.entry.fileName})`,
      );
    }
    // `symlink(2)` is inherently exclusive — it fails with EEXIST rather than following whatever is
    // already at the path — and no entry may be declared beneath a symlink, so `mkdir` above cannot
    // have walked through one either.
    await symlink(target, outputPath);
    return;
  }

  const output = createWriteStream(outputPath, {
    // O_CREAT|O_EXCL: refuses to follow a symlink sitting at the final component.
    flags: 'wx',
    mode: params.entry.mode || 0o644,
  });
  await pipeValidatedZipEntryPayload({ ...params, sink: output });
  params.abortContext.throwIfAborted();
  // Creation modes are filtered by umask; restore the validated archive mode
  // before the protected staging directory is published.
  await chmod(outputPath, params.entry.mode || 0o644);
}

async function extractZipArchiveToDirectory(params: Readonly<{
  abortContext: ArchiveAbortContext;
  allowedEntryRoots?: readonly string[];
  archiveBytes: number;
  archiveFile: FileHandle;
  extractDir: string;
  limits: ArchiveExtractionLimits;
  expectedEntries?: readonly ClosedZipArchiveEntry[];
  zipLinkPolicy?: 'reject';
}>): Promise<void> {
  const budget = createArchiveBudget({
    archiveBytes: params.archiveBytes,
    limits: params.limits,
  });
  const validateEntry = createZipEntryValidator({
    allowedEntryRoots: params.allowedEntryRoots,
    abortContext: params.abortContext,
    budget,
    zipLinkPolicy: params.zipLinkPolicy,
  });
  const entries = await readValidatedZipEntries({
    abortContext: params.abortContext,
    archiveBytes: params.archiveBytes,
    archiveFile: params.archiveFile,
    validateEntry,
  });
  if (params.expectedEntries) assertClosedZipEntriesMatch(entries, params.expectedEntries);
  const centralDirectory = await readZipCentralDirectory({
      abortContext: params.abortContext,
      archiveBytes: params.archiveBytes,
      archiveFile: params.archiveFile,
    });
    const entriesWithOffsets: OffsetValidatedZipArchiveEntry[] = [];
    const ranges: Array<ValidatedZipEntryRange & Readonly<{ fileName: string }>> = [];
    for (const entry of entries) {
      params.abortContext.throwIfAborted();
      const range = await readZipEntryDataOffset({
        abortContext: params.abortContext,
        archiveBytes: params.archiveBytes,
        archiveFile: params.archiveFile,
        centralDirectoryOffset: centralDirectory.offset,
        entry,
      });
      entriesWithOffsets.push({
        ...entry,
        dataOffset: range.dataOffset,
      });
      ranges.push({ ...range, fileName: entry.fileName });
    }
    ranges.sort((left, right) => left.rangeStart - right.rangeStart);
    for (let index = 1; index < ranges.length; index += 1) {
      const previous = ranges[index - 1]!;
      const current = ranges[index]!;
      if (current.rangeStart < previous.rangeEnd) {
        throw new Error(
          `[release-runtime] ZIP local header and payload ranges overlap (${previous.fileName}, ${current.fileName})`,
        );
      }
    }
  // Every link target is read and the whole link graph is proven contained BEFORE anything is
  // created, so a rejected archive never leaves a single link behind for a consumer to follow.
  const symlinkTargetsByPath = new Map<string, string>();
  for (const entry of entriesWithOffsets) {
    if (entry.kind !== 'symlink' || entry.path === null) continue;
    symlinkTargetsByPath.set(entry.path, await readValidatedZipSymlinkTarget({
      abortContext: params.abortContext,
      archiveFile: params.archiveFile,
      entry,
    }));
  }
  assertArchiveSymlinkTargetsAreContained(symlinkTargetsByPath);

  for (const entry of entriesWithOffsets) {
    await extractValidatedZipEntry({
      abortContext: params.abortContext,
      archiveFile: params.archiveFile,
      entry,
      extractDir: params.extractDir,
      symlinkTargetsByPath,
    });
  }
}

export type ArchiveExtractionParams = Readonly<{
  allowedEntryRoots?: readonly string[];
  archivePath: string;
  archiveName: string;
  /** Exact facts from `inspectClosedZipArchiveEntries` or an authenticated release manifest. */
  closedZipLayout?: ClosedZipArchiveLayout;
  extractDir: string;
  limits?: Partial<ArchiveExtractionLimits>;
  signal?: AbortSignal;
  /** Stage only these regular tar files. Every archive entry is still validated and counted. */
  tarFilePaths?: readonly string[];
  tarLinkPolicy?: TarLinkPolicy;
  /** Some package contracts, including browser extensions, forbid every ZIP link. */
  zipLinkPolicy?: 'reject';
}>;

export async function extractFirstPartyReleaseArchiveToDirectory(params: ArchiveExtractionParams): Promise<void> {
  await extractArchivePayloadToDirectory({
    ...params,
    tarLinkPolicy: params.tarLinkPolicy ?? 'skip',
    limits: { ...FIRST_PARTY_RELEASE_ARCHIVE_EXTRACTION_LIMITS, ...params.limits },
  });
}

export async function extractArchivePayloadToDirectory(params: ArchiveExtractionParams): Promise<void> {
  const archiveType = resolveReleaseArchiveFormat(params.archiveName)?.compression;
  if (!archiveType) {
    throw new Error(`[release-runtime] unsupported archive type: ${params.archiveName}`);
  }
  const tarLinkPolicy = params.tarLinkPolicy ?? 'reject';
  if (params.tarFilePaths && (archiveType === 'zip' || (tarLinkPolicy !== 'reject' && tarLinkPolicy !== 'skip'))) {
    throw new Error('[release-runtime] file selection requires a tar archive with links rejected or skipped');
  }
  const selectedFiles = params.tarFilePaths && new Set(
    params.tarFilePaths.map((path) => normalizeArchiveEntryPath(path, 'file')!),
  );

  if (params.closedZipLayout && archiveType !== 'zip') {
    throw new Error('[release-runtime] closed ZIP layout is only valid for ZIP archives');
  }
  if (params.closedZipLayout && params.limits) {
    throw new Error('[release-runtime] closed ZIP layout cannot be combined with generic limits');
  }
  const limits = params.closedZipLayout
    ? deriveClosedZipArchiveLimits(params.closedZipLayout)
    : mergeArchiveExtractionLimits(params.limits);
  const { archiveFile, archiveBytes } = await openArchiveSource(params.archivePath, limits);
  if (params.closedZipLayout && archiveBytes !== params.closedZipLayout.archiveSizeBytes) {
    await archiveFile.close().catch(() => undefined);
    throw new Error('[release-runtime] ZIP archive size does not match its authenticated size');
  }
  let abortContext: ArchiveAbortContext;
  try {
    abortContext = createArchiveAbortContext({
      externalSignal: params.signal,
      timeoutMs: params.closedZipLayout ? null : limits.timeoutMs,
    });
  } catch (error) {
    await archiveFile.close().catch(() => undefined);
    throw error;
  }
  const extractDir = resolve(params.extractDir);
  let stagingDir: string | null = null;

  try {
    abortContext.throwIfAborted();
    const destinationExisted = await assertEmptyExtractionDestination(extractDir);
    const stagingParent = dirname(extractDir);
    await mkdir(stagingParent, { recursive: true });
    stagingDir = await mkdtemp(join(stagingParent, `.${basename(extractDir)}.extract-`));
    abortContext.throwIfAborted();

    if (archiveType === 'zip') {
      await extractZipArchiveToDirectory({
        abortContext,
        allowedEntryRoots: params.allowedEntryRoots,
        archiveBytes,
        archiveFile,
        extractDir: stagingDir,
        limits,
        expectedEntries: params.closedZipLayout?.entries,
        zipLinkPolicy: params.zipLinkPolicy,
      });
    } else {
      await extractTarArchiveToDirectory({
        abortContext,
        allowedEntryRoots: params.allowedEntryRoots,
        archiveBytes,
        archiveFile,
        extractDir: stagingDir,
        compression: archiveType,
        limits,
        linkPolicy: tarLinkPolicy,
        selectedFiles,
      });
    }

    abortContext.throwIfAborted();
    await publishStagedExtraction({
      destinationExisted,
      extractDir,
      stagingDir,
    });
    stagingDir = null;
  } catch (error) {
    let failure: unknown = error;
    try {
      abortContext.throwIfAborted();
    } catch (abortError) {
      failure = abortError;
    }
    if (stagingDir) {
      try {
        await rm(stagingDir, {
          recursive: true,
          force: true,
          maxRetries: 3,
          retryDelay: 10,
        });
      } catch (cleanupError) {
        throw new AggregateError(
          [failure, cleanupError],
          '[release-runtime] archive extraction failed and partial output cleanup also failed',
        );
      }
    }
    throw failure;
  } finally {
    abortContext.dispose();
    await archiveFile.close().catch(() => undefined);
  }
}
