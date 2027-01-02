import { randomUUID } from 'node:crypto';
import { constants as bufferConstants } from 'node:buffer';
import { constants as fsConstants } from 'node:fs';
import { lstat, mkdtemp, open, readFile, realpath, rename, rm, type FileHandle } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join, parse, relative } from 'node:path';

import {
  resolveTransferPayloadManifestHash,
} from '@/machines/transfer/transferPayloadSource';
import { withConfinedWorkspaceSyncParent } from '@/workspaces/sync/workspaceSyncConfinedFileSystem';
import { logger } from '@/ui/logger';

import type { SessionHandoffAgentBundle } from '../types';
import { parseCanonicalSessionHandoffAgentBundle } from './parse';
import { projectSessionHandoffAgentBundleForPredecessor } from './schema';

const ARTIFACT_MAGIC = Buffer.from('HAPPIER_SESSION_HANDOFF_BUNDLE_V2\n', 'utf8');
const ARTIFACT_LENGTH_BYTES = 8;
export const SESSION_HANDOFF_BUNDLE_CHUNK_BYTES = 1024 * 1024;
const SOURCE_FILE_KIND = 'happier.handoff.file.v1';
const ARTIFACT_ENTRY_KIND = 'happier.handoff.entry.v1';

type HandoffSourceFile = Readonly<{
  t: typeof SOURCE_FILE_KIND;
  filePath: string;
  offsetBytes: number;
  sizeBytes: number;
  optionalSnapshot?: true;
}>;
type ArtifactEntry = Readonly<{ source: HandoffSourceFile; staged?: true }>;
type ArtifactManifest = Readonly<{
  t: 'session_handoff_bundle_artifact_v1';
  bundle: unknown;
  entries: readonly Readonly<{ sizeBytes: number }>[];
}>;

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function readSourceFile(value: unknown): HandoffSourceFile | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (record.t !== SOURCE_FILE_KIND) return null;
  if (
    Object.keys(record).some((key) => !['t', 'filePath', 'offsetBytes', 'sizeBytes', 'optionalSnapshot'].includes(key))
    || typeof record.filePath !== 'string'
    || record.filePath.length === 0
    || !isNonNegativeInteger(record.offsetBytes)
    || !isNonNegativeInteger(record.sizeBytes)
    || (record.optionalSnapshot !== undefined && record.optionalSnapshot !== true)
  ) throw new Error('Invalid session handoff file reference');
  return {
    t: SOURCE_FILE_KIND,
    filePath: record.filePath,
    offsetBytes: record.offsetBytes,
    sizeBytes: record.sizeBytes,
    ...(record.optionalSnapshot === true ? { optionalSnapshot: true } : {}),
  };
}

function projectBundleFiles(
  value: unknown,
  snapshots?: ReadonlyMap<number, HandoffSourceFile | null>,
): Readonly<{
  bundle: unknown;
  entries: readonly ArtifactEntry[];
}> {
  const entries: ArtifactEntry[] = [];
  const active = new WeakSet<object>();
  let sourceIndex = 0;
  const visit = (current: unknown, inArray: boolean): unknown => {
    const source = readSourceFile(current);
    if (source) {
      const snapshot = snapshots?.get(sourceIndex++);
      if (snapshot === null) return null;
      const included = snapshot ?? source;
      const entry = entries.length;
      entries.push({ source: included, ...(snapshot ? { staged: true } : {}) });
      return { t: ARTIFACT_ENTRY_KIND, entry, sizeBytes: included.sizeBytes };
    }
    if (current === null || typeof current === 'string' || typeof current === 'boolean') return current;
    if (typeof current === 'number') return Number.isFinite(current) ? current : null;
    if (current === undefined || typeof current === 'function' || typeof current === 'symbol') {
      return inArray ? null : undefined;
    }
    if (typeof current !== 'object' || active.has(current)) {
      throw new Error('Invalid session handoff transfer payload');
    }
    active.add(current);
    try {
      if (Array.isArray(current)) return current.map(item => visit(item, true));
      const projected: Record<string, unknown> = {};
      for (const [key, item] of Object.entries(current)) {
        const next = visit(item, false);
        if (next !== undefined) projected[key] = next;
      }
      return projected;
    } finally {
      active.delete(current);
    }
  };
  return { bundle: visit(value, false), entries };
}

/** Every native source file an Agent bundle references, in the shape `projectBundleFiles` reads. */
export function listSessionHandoffAgentBundleSourceFilePaths(value: unknown): string[] {
  const paths: string[] = [];
  const seen = new WeakSet<object>();
  const visit = (current: unknown): void => {
    const source = readSourceFile(current);
    if (source) {
      paths.push(source.filePath);
      return;
    }
    if (!current || typeof current !== 'object' || seen.has(current)) return;
    seen.add(current);
    for (const item of Array.isArray(current) ? current : Object.values(current)) visit(item);
  };
  visit(value);
  return paths;
}

/** Rebase only the lazy slices of the artifact that the handoff job received.
 * The parsed Agent payload never supplies a daemon filesystem read path. */
export function rebaseSessionHandoffAgentBundleFilePaths(
  bundle: SessionHandoffAgentBundle,
  sourcePath: string | undefined,
  destinationPath: string,
): Readonly<{ bundle: SessionHandoffAgentBundle; sourcePath: string }> | null {
  let filePath: string | undefined;
  const visit = (value: unknown): unknown => {
    const source = readSourceFile(value);
    if (source) {
      if (source.filePath !== sourcePath) throw new Error('Invalid session handoff transfer payload');
      filePath = source.filePath;
      return { ...source, filePath: destinationPath };
    }
    if (!value || typeof value !== 'object') return value;
    if (Array.isArray(value)) return value.map(visit);
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, visit(item)]));
  };
  const fields = Object.fromEntries(Object.entries(bundle).map(([key, value]) => [key, visit(value)]));
  return filePath ? { bundle: { ...fields, agentId: bundle.agentId }, sourcePath: filePath } : null;
}

async function appendFile(
  write: WriteArtifactBytes,
  source: HandoffSourceFile,
  sourceRoot: string | undefined,
  signal: AbortSignal | undefined,
  onBytesWritten?: (bytesWritten: number) => void,
): Promise<void> {
  if (source.optionalSnapshot && !isAbsolute(source.filePath)) throw new Error('Invalid session handoff file reference');
  const confinementRoot = sourceRoot ?? (
    source.optionalSnapshot && process.platform === 'linux' ? parse(source.filePath).root : undefined
  );
  if (confinementRoot) {
    if (!isAbsolute(source.filePath)) throw new Error('Invalid session handoff file reference');
    return await withConfinedWorkspaceSyncParent({
      rootPath: confinementRoot,
      relativePath: relative(confinementRoot, source.filePath),
      run: ({ parentHandlePath, finalName }) => copySource(join(parentHandlePath, finalName),
        fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK),
    });
  }
  if (source.optionalSnapshot && await realpath(source.filePath) !== source.filePath) {
    throw new Error('Invalid session handoff file reference');
  }
  await copySource(source.filePath, source.optionalSnapshot
    ? fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK
    : 'r');

  async function copySource(path: string, flags: string | number): Promise<void> {
    const input = await open(path, flags);
    try {
      const stats = await input.stat();
      if (source.offsetBytes + source.sizeBytes > stats.size
        || sourceRoot && (!stats.isFile() || stats.uid !== process.getuid?.())
        || source.optionalSnapshot && (!stats.isFile() || source.offsetBytes !== 0 || stats.size !== source.sizeBytes)) {
        throw new Error('Invalid session handoff file reference');
      }
      await appendSlice(write, input, source, signal, onBytesWritten);
      if (source.optionalSnapshot) {
        const after = await lstat(path);
        if (!after.isFile() || after.dev !== stats.dev || after.ino !== stats.ino
          || after.size !== stats.size || after.mtimeMs !== stats.mtimeMs || after.ctimeMs !== stats.ctimeMs
          || (!confinementRoot && await realpath(path) !== path)) {
          throw new Error('Session handoff source file changed during export');
        }
      }
    } finally {
      await input.close().catch(() => logger.warnLocalFile('[Session handoff] Source file close failed'));
    }
  }
}

async function appendSlice(
  write: WriteArtifactBytes,
  input: FileHandle,
  source: HandoffSourceFile,
  signal: AbortSignal | undefined,
  onBytesWritten?: (bytesWritten: number) => void,
): Promise<void> {
  let remaining = source.sizeBytes;
  let position = source.offsetBytes;
  const buffer = Buffer.allocUnsafe(Math.min(SESSION_HANDOFF_BUNDLE_CHUNK_BYTES, Math.max(1, remaining)));
  while (remaining > 0) {
    signal?.throwIfAborted();
    const requested = Math.min(buffer.length, remaining);
    const { bytesRead } = await input.read(buffer, 0, requested, position);
    if (bytesRead === 0) throw new Error('Session handoff source file changed during export');
    await write(buffer.subarray(0, bytesRead));
    position += bytesRead;
    remaining -= bytesRead;
    onBytesWritten?.(bytesRead);
  }
}

type ExportProgress = (progress: Readonly<{ currentBytes: number; totalBytes: number }>) => void;
type WriteArtifactBytes = (bytes: Uint8Array) => Promise<void>;
export type SessionHandoffArtifactWriter = (
  filePath: string,
  onProgress?: ExportProgress,
) => Promise<Readonly<{ sizeBytes: number; manifestHash: string }>>;

/** Daemon-side publication owns the private destination and the integrity hash in either placement. */
export async function publishSessionHandoffAgentBundleArtifact(
  filePath: string,
  write: (file: FileHandle) => Promise<void>,
  signal?: AbortSignal,
): ReturnType<SessionHandoffArtifactWriter> {
  const temporaryPath = `${filePath}.${randomUUID()}.tmp`;
  const target = await open(temporaryPath, 'wx', 0o600);
  let published = false;
  try {
    await write(target);
    const { size: sizeBytes } = await target.stat();
    await target.close();
    const manifestHash = await resolveTransferPayloadManifestHash({ kind: 'file', filePath: temporaryPath, sizeBytes });
    signal?.throwIfAborted();
    await rename(temporaryPath, filePath);
    published = true;
    return { sizeBytes, manifestHash };
  } finally {
    await target.close().catch(() => logger.warnLocalFile('[Session handoff] Artifact staging file close failed'));
    if (!published) await rm(temporaryPath, { force: true }).catch(() => logger.warnLocalFile('[Session handoff] Artifact staging cleanup failed'));
  }
}

export async function writeSessionHandoffAgentBundleArtifactContents(params: Readonly<{
  write: WriteArtifactBytes;
  agentBundle: SessionHandoffAgentBundle;
  onProgress?: ExportProgress;
  sourceRoot?: string;
  signal?: AbortSignal;
}>): Promise<void> {
  const { agentBundle, write } = params;
  const normalized = parseCanonicalSessionHandoffAgentBundle(agentBundle);
  const predecessor = projectSessionHandoffAgentBundleForPredecessor(normalized);
  const projected = projectBundleFiles(predecessor);
  if (!projected.entries.some(({ source }) => source.optionalSnapshot)) {
    await writeProjected(projected);
    return;
  }

  // The manifest comes before its bytes. Snapshot optional files first so a
  // disappearance, replacement or read failure cannot strand a declared slice.
  const snapshots = new Map<number, HandoffSourceFile | null>();
  const scratch = await mkdtemp(join(tmpdir(), 'happier-handoff-')).catch(() => undefined);
  try {
    for (const [index, { source }] of projected.entries.entries()) {
      if (!source.optionalSnapshot) continue;
      params.signal?.throwIfAborted();
      snapshots.set(index, null);
      if (!scratch) continue;
      const filePath = join(scratch, String(index));
      try {
        const file = await open(filePath, 'wx', 0o600);
        try {
          await appendFile(bytes => file.writeFile(bytes), source, params.sourceRoot, params.signal);
        } finally {
          await file.close();
        }
        snapshots.set(index, { t: SOURCE_FILE_KIND, filePath, offsetBytes: 0, sizeBytes: source.sizeBytes });
      } catch {
        params.signal?.throwIfAborted();
        await rm(filePath, { force: true }).catch(() => logger.warnLocalFile('[Session handoff] Optional snapshot cleanup failed'));
      }
    }
    await writeProjected(projectBundleFiles(predecessor, snapshots));
  } finally {
    if (scratch) await rm(scratch, { recursive: true, force: true })
      .catch(() => logger.warnLocalFile('[Session handoff] Optional staging cleanup failed'));
  }

  async function writeProjected(projected: ReturnType<typeof projectBundleFiles>): Promise<void> {
    const manifest: ArtifactManifest = {
      t: 'session_handoff_bundle_artifact_v1',
      bundle: projected.bundle,
      entries: projected.entries.map((entry) => ({ sizeBytes: entry.source.sizeBytes })),
    };
    const manifestBytes = Buffer.from(JSON.stringify(manifest), 'utf8');

    const totalBytes = projected.entries.reduce((sum, entry) => sum + entry.source.sizeBytes, 0);
    let currentBytes = 0;
    let lastReportedBytes = 0;
    const reportProgress = (force = false) => {
      if (!params.onProgress) return;
      if (!force && currentBytes - lastReportedBytes < 16 * 1024 * 1024) return;
      lastReportedBytes = currentBytes;
      params.onProgress({ currentBytes, totalBytes });
    };
    reportProgress(true);
    const length = Buffer.alloc(ARTIFACT_LENGTH_BYTES);
    length.writeBigUInt64BE(BigInt(manifestBytes.length));
    await write(ARTIFACT_MAGIC);
    await write(length);
    await write(manifestBytes);
    for (const entry of projected.entries) {
      await appendFile(write, entry.source, entry.staged ? undefined : params.sourceRoot, params.signal, (bytesWritten) => {
        currentBytes += bytesWritten;
        reportProgress();
      });
    }
    reportProgress(true);
  }
}

export async function writeSessionHandoffAgentBundleArtifact(params: Readonly<{
  agentBundle: SessionHandoffAgentBundle;
  filePath: string;
  onProgress?: ExportProgress;
}>): ReturnType<SessionHandoffArtifactWriter> {
  return await publishSessionHandoffAgentBundleArtifact(params.filePath,
    target => writeSessionHandoffAgentBundleArtifactContents({ ...params, write: bytes => target.writeFile(bytes) }));
}

async function readExactly(file: Awaited<ReturnType<typeof open>>, length: number, position: number): Promise<Buffer> {
  const buffer = Buffer.allocUnsafe(length);
  let total = 0;
  while (total < length) {
    const { bytesRead } = await file.read(buffer, total, length - total, position + total);
    if (bytesRead === 0) throw new Error('Invalid session handoff transfer payload');
    total += bytesRead;
  }
  return buffer;
}

export function readSessionHandoffAgentBundleFileChunk(file: FileHandle, sizeBytes: number, offsetBytes: number): Promise<Buffer> {
  if (!Number.isSafeInteger(offsetBytes) || offsetBytes < 0 || offsetBytes >= sizeBytes) {
    throw new Error('Invalid session handoff transfer offset');
  }
  return readExactly(file, Math.min(SESSION_HANDOFF_BUNDLE_CHUNK_BYTES, sizeBytes - offsetBytes), offsetBytes);
}

function materializeBundleFiles(
  value: unknown,
  artifact?: Readonly<{
    filePath: string;
    slices: readonly Readonly<{ offsetBytes: number; sizeBytes: number }>[];
  }>,
): unknown {
  const visit = (current: unknown): unknown => {
    if (!current || typeof current !== 'object') return current;
    if (Array.isArray(current)) return current.map(visit);
    const record = current as Record<string, unknown>;
    if (record.t === SOURCE_FILE_KIND) throw new Error('Invalid session handoff transfer payload');
    if (artifact && record.t === ARTIFACT_ENTRY_KIND) {
      if (
        Object.keys(record).some((key) => !['t', 'entry', 'sizeBytes'].includes(key))
        || !isNonNegativeInteger(record.entry)
        || !isNonNegativeInteger(record.sizeBytes)
      ) throw new Error('Invalid session handoff transfer payload');
      const slice = artifact.slices[record.entry];
      if (!slice || slice.sizeBytes !== record.sizeBytes) throw new Error('Invalid session handoff transfer payload');
      return { t: SOURCE_FILE_KIND, filePath: artifact.filePath, ...slice };
    }
    return Object.fromEntries(Object.entries(record).map(([key, value]) => [key, visit(value)]));
  };
  return visit(value);
}

export async function readSessionHandoffAgentBundleFile(
  agentBundleFilePath: string,
): Promise<SessionHandoffAgentBundle> {
  const file = await open(agentBundleFilePath, 'r');
  try {
    const prefix = await readExactly(file, ARTIFACT_MAGIC.length, 0).catch(() => null);
    if (!prefix?.equals(ARTIFACT_MAGIC)) {
      let payload: unknown;
      try {
        payload = JSON.parse(await readFile(agentBundleFilePath, 'utf8')) as unknown;
      } catch {
        throw new Error('Invalid session handoff transfer payload');
      }
      return parseCanonicalSessionHandoffAgentBundle(materializeBundleFiles(payload));
    }
    const lengthBytes = await readExactly(file, ARTIFACT_LENGTH_BYTES, ARTIFACT_MAGIC.length);
    const manifestLengthBig = lengthBytes.readBigUInt64BE();
    const manifestOffset = ARTIFACT_MAGIC.length + ARTIFACT_LENGTH_BYTES;
    const fileSize = (await file.stat()).size;
    // Allocate only bytes present in this artifact and representable by Node's
    // Buffer/number APIs. A remote length header does not establish either fact.
    if (!Number.isSafeInteger(fileSize)
      || manifestLengthBig > BigInt(Math.max(0, fileSize - manifestOffset))
      || manifestLengthBig > BigInt(bufferConstants.MAX_LENGTH)) {
      throw new Error('Invalid session handoff transfer payload');
    }
    const manifestLength = Number(manifestLengthBig);
    let manifest: ArtifactManifest;
    try {
      const value = JSON.parse((await readExactly(file, manifestLength, manifestOffset)).toString('utf8')) as unknown;
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
      const record = value as Record<string, unknown>;
      if (record.t !== 'session_handoff_bundle_artifact_v1' || !Array.isArray(record.entries)) throw new Error();
      const entries = record.entries.map((entry) => {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw new Error();
        const sizeBytes = (entry as Record<string, unknown>).sizeBytes;
        if (!isNonNegativeInteger(sizeBytes)) throw new Error();
        return { sizeBytes };
      });
      manifest = { t: 'session_handoff_bundle_artifact_v1', bundle: record.bundle, entries };
    } catch {
      throw new Error('Invalid session handoff transfer payload');
    }
    const payloadOffset = manifestOffset + manifestLength;
    const slices: Array<{ offsetBytes: number; sizeBytes: number }> = [];
    let offsetBytes = payloadOffset;
    for (const entry of manifest.entries) {
      if (entry.sizeBytes > fileSize - offsetBytes) throw new Error('Invalid session handoff transfer payload');
      slices.push({ offsetBytes, sizeBytes: entry.sizeBytes });
      offsetBytes += entry.sizeBytes;
    }
    if (fileSize !== offsetBytes || (await file.stat()).size !== offsetBytes) throw new Error('Invalid session handoff transfer payload');
    return parseCanonicalSessionHandoffAgentBundle(materializeBundleFiles(manifest.bundle, {
      filePath: agentBundleFilePath,
      slices,
    }));
  } finally {
    await file.close();
  }
}
