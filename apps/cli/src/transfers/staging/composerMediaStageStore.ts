import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import {
  copyFile,
  link,
  lstat,
  mkdir,
  open,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises';
import { isAbsolute, join, relative, sep } from 'node:path';

import { ComposerContentHandleV1Schema, ComposerContentClaimantV1Schema, type ComposerContentClaimantV1 } from '@happier-dev/protocol/runtime/input/composerContentV1';
import {
  ComposerAttachmentStageFolderV1Schema,
  ComposerAttachmentStageHandleV1Schema,
  OrdinaryAttachmentClaimantV1Schema,
  ScheduledAttachmentClaimantV1Schema,
  type ComposerAttachmentStageFolderV1,
  type ComposerAttachmentStageHandleV1,
  type ScheduledAttachmentClaimantV1,
  type DraftAttachmentClaimantV1,
  type OrdinaryAttachmentClaimantV1,
} from '@happier-dev/protocol/runtime/input/composerContentV1';
import type { AttachmentPayloadV1 } from '@happier-dev/protocol/transfers/attachments/attachmentPayloadV1';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import { createProtocolStoredReadSchema } from '@happier-dev/protocol/plugins/actions/protocol-composable-schema';
import { ComposerInstanceIdSchema } from '@happier-dev/protocol/runtime/input/composerAttachmentV1';
import type { ComposerContentHandleV1, ComposerContentMediaKindV1, ComposerContentMimeTypeV1, PluginContributionIdentityV1, SessionExecutionTargetV1 } from '@happier-dev/protocol';
import { ComposerRefV1Schema } from '@happier-dev/protocol/plugins/ui/composerRef';
import { PendingLocalIdSchema } from '@happier-dev/protocol/sessions/pending/pendingLocalId';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { composerRefsV1Equal } from '@happier-dev/protocol/plugins/ui/composerRef';
import { configuration } from '@/configuration';
import {
  isSessionMediaImageMimeType,
  sessionMediaKindForMimeType,
  sniffSessionMediaMimeType,
  hasSessionMediaVideoHeader,
  type SupportedSessionMediaMimeType,
} from '@/session/media/mime';
import { sanitizeSessionMediaFileName } from '@/session/media/names';
import { mapWithConcurrency } from '@/utils/async/mapWithConcurrency';
import { namesStageExecutionTarget } from './stageExecutionTarget';

const STAGE_FS_CONCURRENCY = 16;

const MANIFEST_VERSION = 1 as const;
const ComposerRefV1StoredSchema = createProtocolStoredReadSchema(ComposerRefV1Schema);
const MANIFEST_MAX_BYTES = 16 * 1024;
const MIME_SNIFF_BYTES = 4 * 1024;
const CONTENT_FILE_NAME = 'content';
const ATTACHMENT_FILES_DIRECTORY = 'files';
const MANIFEST_FILE_NAME = 'manifest.json';
const CLAIM_FILE_NAME = 'claim.json';
const COMPLETED_DIRECTORY_NAME = 'completed';
const PENDING_DIRECTORY_NAME = '.pending';
const STAGE_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;

export const COMPOSER_MEDIA_STAGE_ORPHAN_TTL_MS = 30 * 24 * 60 * 60 * 1000;

type ComposerMediaStageManifest = Readonly<{
  v: typeof MANIFEST_VERSION;
  createdAtMs: number;
  handle: ComposerContentHandleV1;
  /** Internal producer fact; ordinary mutable uploads omit it. */
  custody?: 'submission';
}>;

type OrdinaryStageManifest = Readonly<{
  v: typeof MANIFEST_VERSION;
  createdAtMs: number;
  accountId: string;
  handle: ComposerAttachmentStageHandleV1;
  layoutSizeBytes?: number;
}>;
type StageManifest = ComposerMediaStageManifest | OrdinaryStageManifest;
export type ComposerMediaStageClaimant = ComposerContentClaimantV1;
type StageClaimant = ComposerMediaStageClaimant | OrdinaryAttachmentClaimantV1;

type OrdinaryStageRequest<TClaimant = OrdinaryAttachmentClaimantV1> = Readonly<{
  handle: ComposerAttachmentStageHandleV1;
  claimant: TClaimant;
}>;
type OrdinaryStageClaim = Readonly<{ status: 'claimed'; handle: ComposerAttachmentStageHandleV1 }> | StageUnavailable;
type StageUnavailable = Extract<ComposerMediaStageInspection, { status: 'unavailable' }>;
export type ScheduledAttachmentFile = Readonly<{ path: string; sizeBytes: number; sha256: string }>;
type ScheduledStageRead =
  | Readonly<{ status: 'ready'; attachment: AttachmentPayloadV1<ScheduledAttachmentFile> }>
  | (StageUnavailable & Readonly<{ name: string }>);

type ComposerMediaStageFailureCode =
  | 'invalid_metadata'
  | 'target_mismatch'
  | 'source_corrupt'
  | 'stage_corrupt'
  | 'stage_unavailable';

type ComposerMediaStageFailure = Readonly<{
  success: false;
  error: string;
  code: ComposerMediaStageFailureCode;
}>;

export type ComposerMediaStageFinalizeResult =
  | Readonly<{ success: true; handle: ComposerContentHandleV1 }>
  | ComposerMediaStageFailure;

export type ComposerMediaStageInspection =
  | Readonly<{
      status: 'ready';
      handle: ComposerContentHandleV1;
      filePath: string;
      mediaKind: ComposerContentMediaKindV1;
      mimeType: ComposerContentMimeTypeV1;
      name: string;
      sizeBytes: number;
      sha256: string;
      isSubmissionSnapshot?: true;
    }>
  | Readonly<{
      status: 'unavailable';
      reason: 'notFound' | 'expired' | 'targetMismatch' | 'ownerMismatch' | 'claimedElsewhere' | 'corrupt';
    }>;

export type ComposerMediaStageReleaseResult =
  | Readonly<{ status: 'released' }>
  | Readonly<{
      status: 'unavailable';
      reason: 'notFound' | 'expired' | 'targetMismatch' | 'ownerMismatch' | 'claimedElsewhere' | 'corrupt';
    }>;

export type ComposerMediaStageClaimResult =
  | Readonly<{ status: 'claimed'; newlyAcquired: boolean }>
  | Extract<ComposerMediaStageInspection, { status: 'unavailable' }>;

export type ComposerMediaStageStore = Readonly<{
  finalizeAttachmentUpload: (input: Readonly<{
    tempPath: string;
    sizeBytes: number;
    sha256: string;
    executionTarget: SessionExecutionTargetV1;
    accountId: string;
    kind: ComposerAttachmentStageHandleV1['kind'];
    name: string;
  }>) => Promise<Readonly<{ success: true; handle: ComposerAttachmentStageHandleV1 }> | ComposerMediaStageFailure>;
  claimAttachment: (request: OrdinaryStageRequest & Readonly<{
    sourceClaimant?: OrdinaryAttachmentClaimantV1;
  }>) => Promise<OrdinaryStageClaim>;
  readAttachment: (request: OrdinaryStageRequest) => Promise<ScheduledStageRead>;
  releaseDraftAttachment: (request: OrdinaryStageRequest<DraftAttachmentClaimantV1>) => Promise<ComposerMediaStageReleaseResult>;
  listScheduledAttachmentClaims: (accountId: string) => Promise<ReadonlyMap<string, readonly ComposerAttachmentStageHandleV1[]>>;
  releaseScheduledAttachment: (request: OrdinaryStageRequest<ScheduledAttachmentClaimantV1> & Readonly<{
    confirmation: (ScheduledAttachmentClaimantV1 & Readonly<{ status: 'removed' }>) | null;
  }>) => Promise<ComposerMediaStageReleaseResult>;
  finalizeUpload: (input: Readonly<{
    tempPath: string;
    sizeBytes: number;
    sha256: string;
    executionTarget: SessionExecutionTargetV1;
    owner: PluginContributionIdentityV1;
    mediaKind: ComposerContentMediaKindV1;
    mimeType: ComposerContentMimeTypeV1;
    name: string;
  }>) => Promise<ComposerMediaStageFinalizeResult>;
  inspectForDownload: (input: Readonly<{
    handle: ComposerContentHandleV1;
    executionTarget: SessionExecutionTargetV1;
    owner: PluginContributionIdentityV1;
  }>) => Promise<ComposerMediaStageInspection>;
  inspectForFinalization: (input: Readonly<{
    handle: ComposerContentHandleV1;
    executionTarget: SessionExecutionTargetV1;
    owner: PluginContributionIdentityV1;
    claimant?: ComposerMediaStageClaimant;
  }>) => Promise<ComposerMediaStageInspection>;
  claim: (input: Readonly<{
    handle: ComposerContentHandleV1;
    executionTarget: SessionExecutionTargetV1;
    owner: PluginContributionIdentityV1;
    claimant: ComposerMediaStageClaimant;
  }>) => Promise<ComposerMediaStageClaimResult>;
  release: (input: Readonly<{
    handle: ComposerContentHandleV1;
    executionTarget: SessionExecutionTargetV1;
    owner: PluginContributionIdentityV1;
    claimant?: ComposerMediaStageClaimant;
  }>) => Promise<ComposerMediaStageReleaseResult>;
  forkClaimForSubmission: (input: Readonly<{
    handle: ComposerContentHandleV1;
    executionTarget: SessionExecutionTargetV1;
    owner: PluginContributionIdentityV1;
    sourceClaimant: ComposerMediaStageClaimant;
    destinationClaimant: ComposerMediaStageClaimant;
    messageLocalId: string;
  }>) => Promise<
    ComposerMediaStageClaimResult &
      Readonly<{
        handle?: ComposerContentHandleV1;
        filePath?: string;
        sourceIsSubmissionSnapshot?: true;
      }>
  >;
}>;

function unavailable(reason: Extract<ComposerMediaStageInspection, { status: 'unavailable' }>['reason']): Extract<ComposerMediaStageInspection, { status: 'unavailable' }> {
  return { status: 'unavailable', reason };
}

function failure(code: ComposerMediaStageFailureCode, error: string): ComposerMediaStageFailure {
  return { success: false, code, error };
}

function sameOwner(
  left: PluginContributionIdentityV1,
  right: PluginContributionIdentityV1,
): boolean {
  return left.pluginId === right.pluginId && left.localId === right.localId;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function readManifest(value: unknown): StageManifest | null {
  if (!isRecord(value)) return null;
  if (value.v !== MANIFEST_VERSION) return null;
  const createdAtMs = value.createdAtMs;
  if (typeof createdAtMs !== 'number' || !Number.isSafeInteger(createdAtMs) || createdAtMs < 0) return null;
  if (isRecord(value.handle) && !Object.hasOwn(value.handle, 'owner')) {
    const handle = ComposerAttachmentStageHandleV1Schema.safeParse(value.handle);
    if (!handle.success || typeof value.accountId !== 'string' || value.accountId.length === 0) return null;
    const layoutSizeBytes = value.layoutSizeBytes;
    if (handle.data.kind === 'folder') {
      if (typeof layoutSizeBytes !== 'number' || !Number.isSafeInteger(layoutSizeBytes) || layoutSizeBytes <= 0) return null;
      return { v: MANIFEST_VERSION, createdAtMs, handle: handle.data, accountId: value.accountId, layoutSizeBytes };
    }
    return { v: MANIFEST_VERSION, createdAtMs, handle: handle.data, accountId: value.accountId };
  }
  const handle = createStoredReadSchema(ComposerContentHandleV1Schema).safeParse(value.handle);
  if (!handle.success) return null;
  if (value.custody !== undefined && value.custody !== 'submission') return null;
  return {
    v: MANIFEST_VERSION,
    createdAtMs,
    handle: handle.data,
    ...(value.custody === 'submission' ? { custody: 'submission' } : {}),
  };
}

function readClaimant(value: unknown, stored = false): ComposerMediaStageClaimant | null {
  if (!stored) {
    const parsed = ComposerContentClaimantV1Schema.safeParse(value);
    return parsed.success ? parsed.data : null;
  }
  if (!isRecord(value)) return null;
  const composer = ComposerRefV1StoredSchema.safeParse(value.composer);
  const attachmentInstanceId = ComposerInstanceIdSchema.safeParse(value.attachmentInstanceId);
  return composer.success && attachmentInstanceId.success
    ? { composer: composer.data, attachmentInstanceId: attachmentInstanceId.data }
    : null;
}

function sameClaimant(left: StageClaimant, right: StageClaimant): boolean {
  if ('automationId' in left) {
    return 'automationId' in right && left.automationId === right.automationId && left.accountId === right.accountId;
  }

  if ('draftId' in left) {
    return 'draftId' in right && left.draftId === right.draftId && left.accountId === right.accountId;
  }
  if (!('composer' in right)) return false;
  return left.attachmentInstanceId === right.attachmentInstanceId
    && composerRefsV1Equal(left.composer, right.composer);
}

function deterministicStageId(input: string): string {
  const bytes = Buffer.from(createHash('sha256').update(input).digest().subarray(0, 16));
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

async function readStageClaim(
  directory: string,
): Promise<StageClaimant | null | 'unattachedRelease' | 'corrupt'> {
  const path = join(directory, CLAIM_FILE_NAME);
  try {
    const stat = await lstat(path).catch(missingStageEntry);
    if (!stat) return null;
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size <= 0 || stat.size > MANIFEST_MAX_BYTES) {
      return 'corrupt';
    }
    const raw = await readFile(path, 'utf8').catch(missingStageEntry);
    if (raw === null) return null;
    const value = JSON.parse(raw) as unknown;
    if (isRecord(value) && value.unattachedRelease === true) {
      return 'unattachedRelease';
    }
    if (isRecord(value) && !Object.hasOwn(value, 'composer') && Object.hasOwn(value, 'accountId')) {
      const parsed = OrdinaryAttachmentClaimantV1Schema.safeParse(value);
      return parsed.success ? parsed.data : 'corrupt';
    }
    return readClaimant(value, true) ?? 'corrupt';
  } catch {
    return 'corrupt';
  }
}

function normalizeSha256(value: string): string | null {
  const normalized = value.trim().toLowerCase();
  return /^[a-f0-9]{64}$/u.test(normalized) ? normalized : null;
}

function readPositiveSafeInteger(value: number): number | null {
  return Number.isSafeInteger(value) && value > 0 ? value : null;
}

function normalizeSupportedMimeType(value: ComposerContentMimeTypeV1): SupportedSessionMediaMimeType {
  return value;
}

const COPY_VERIFY_CHUNK_BYTES = 64 * 1024;

function matchesSniffedMime(prefix: Buffer, handle: ComposerContentHandleV1): boolean {
  const mimeType = normalizeSupportedMimeType(handle.mimeType);
  if (isSessionMediaImageMimeType(mimeType)) {
    return sniffSessionMediaMimeType(prefix) === mimeType;
  }
  return handle.mediaKind === 'video' && hasSessionMediaVideoHeader(prefix, mimeType);
}

function missingStageEntry(error: unknown): null {
  if (error instanceof Error && Reflect.get(error, 'code') === 'ENOENT') return null;
  throw error;
}

class StageSourceAbsentError extends Error {}

async function statStageSource(path: string) {
  const stat = await lstat(path).catch(missingStageEntry);
  if (!stat) throw new StageSourceAbsentError();
  return stat;
}

async function linkStageSource(path: string, destination: string, sizeBytes: number): Promise<void> {
  const stat = await statStageSource(path);
  if (!stat.isFile() || stat.size !== sizeBytes) throw new Error('Attachment content is unavailable');
  try {
    await link(path, destination);
  } catch (error) {
    missingStageEntry(error);
    // link can report ENOENT for either side. Only a missing source qualifies.
    await statStageSource(path);
    throw error;
  }
}

async function isRegularContentFile(path: string, sizeBytes: number): Promise<boolean> {
  const stat = await lstat(path).catch(() => null);
  return stat !== null && stat.isFile() && stat.size === sizeBytes;
}

/** Verifies staged bytes against their declared handle in one streaming pass (hash + MIME prefix). */
async function verifyContentFile(input: Readonly<{
  path: string;
  handle: Readonly<{ sizeBytes: number; sha256: string }> | ComposerContentHandleV1;
}>): Promise<boolean> {
  if (!await isRegularContentFile(input.path, input.handle.sizeBytes)) return false;
  const hash = createHash('sha256');
  const prefixCapacity = 'mediaKind' in input.handle ? Math.min(MIME_SNIFF_BYTES, Math.max(1, input.handle.sizeBytes)) : 0;
  const prefixBuffer = Buffer.allocUnsafe(prefixCapacity);
  let prefixLength = 0;
  let totalBytes = 0;
  try {
    for await (const rawChunk of createReadStream(input.path)) {
      const chunk = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk);
      totalBytes += chunk.byteLength;
      if (totalBytes > input.handle.sizeBytes) return false;
      hash.update(chunk);
      if (prefixLength < prefixCapacity) {
        const toCopy = Math.min(prefixCapacity - prefixLength, chunk.byteLength);
        chunk.copy(prefixBuffer, prefixLength, 0, toCopy);
        prefixLength += toCopy;
      }
    }
  } catch {
    return false;
  }
  if (totalBytes !== input.handle.sizeBytes) return false;
  if (hash.digest('hex') !== input.handle.sha256.toLowerCase()) return false;
  return !('mediaKind' in input.handle) || matchesSniffedMime(prefixBuffer.subarray(0, prefixLength), input.handle);
}

/**
 * Copies source bytes into a freshly created private destination while simultaneously
 * computing SHA-256, exact byte count, and MIME prefix in one pass.
 * Validates the MIME header from the first read chunk before creating destination directories,
 * and guarantees the exact bytes committed at destinationPath match handle without re-reading.
 */
async function copyAndVerifyContentFile(input: Readonly<{
  sourcePath: string;
  destinationPath: string;
  prepareDestination?: () => Promise<void>;
  handle: ComposerContentHandleV1;
}>): Promise<'ok' | 'source_corrupt' | 'io_error'> {
  const srcHandle = await open(input.sourcePath, 'r').catch(() => null);
  if (!srcHandle) return 'source_corrupt';
  let dstHandle: Awaited<ReturnType<typeof open>> | null = null;
  try {
    const hash = createHash('sha256');
    const prefixCapacity = Math.min(MIME_SNIFF_BYTES, Math.max(1, input.handle.sizeBytes));
    const prefixBuffer = Buffer.allocUnsafe(prefixCapacity);
    let prefixLength = 0;
    let totalBytes = 0;
    const buffer = Buffer.allocUnsafe(Math.min(COPY_VERIFY_CHUNK_BYTES, Math.max(MIME_SNIFF_BYTES, input.handle.sizeBytes)));

    // Read the first chunk before creating pending/completed directories so corrupt/mislabeled sources fail cleanly with zero writes.
    const firstRead = await srcHandle.read(buffer, 0, buffer.byteLength, 0);
    if (firstRead.bytesRead === 0) return 'source_corrupt';
    totalBytes = firstRead.bytesRead;
    if (totalBytes > input.handle.sizeBytes) return 'source_corrupt';
    const firstSlice = buffer.subarray(0, firstRead.bytesRead);
    const firstPrefixCopy = Math.min(prefixCapacity, firstRead.bytesRead);
    firstSlice.copy(prefixBuffer, 0, 0, firstPrefixCopy);
    prefixLength = firstPrefixCopy;
    if (prefixLength >= prefixCapacity && !matchesSniffedMime(prefixBuffer.subarray(0, prefixLength), input.handle)) {
      return 'source_corrupt';
    }

    if (input.prepareDestination) {
      await input.prepareDestination();
    }
    dstHandle = await open(input.destinationPath, 'wx');
    hash.update(firstSlice);
    let written = 0;
    while (written < firstSlice.byteLength) {
      const res = await dstHandle.write(firstSlice, written, firstSlice.byteLength - written);
      written += res.bytesWritten;
    }

    for (;;) {
      const { bytesRead } = await srcHandle.read(buffer, 0, buffer.byteLength, totalBytes);
      if (bytesRead === 0) break;
      totalBytes += bytesRead;
      if (totalBytes > input.handle.sizeBytes) return 'source_corrupt';
      const slice = buffer.subarray(0, bytesRead);
      hash.update(slice);
      if (prefixLength < prefixCapacity) {
        const toCopy = Math.min(prefixCapacity - prefixLength, bytesRead);
        slice.copy(prefixBuffer, prefixLength, 0, toCopy);
        prefixLength += toCopy;
      }
      written = 0;
      while (written < bytesRead) {
        const res = await dstHandle.write(slice, written, bytesRead - written);
        written += res.bytesWritten;
      }
    }
    if (totalBytes !== input.handle.sizeBytes) return 'source_corrupt';
    if (hash.digest('hex') !== input.handle.sha256.toLowerCase()) return 'source_corrupt';
    if (!matchesSniffedMime(prefixBuffer.subarray(0, prefixLength), input.handle)) return 'source_corrupt';
    return 'ok';
  } catch {
    return 'io_error';
  } finally {
    await srcHandle.close().catch(() => undefined);
    await dstHandle?.close().catch(() => undefined);
  }
}

async function readBoundedManifest(path: string): Promise<StageManifest | null> {
  const manifestStat = await lstat(path).catch(() => null);
  if (
    !manifestStat?.isFile()
    || manifestStat.isSymbolicLink()
    || manifestStat.size <= 0
    || manifestStat.size > MANIFEST_MAX_BYTES
  ) {
    return null;
  }
  const raw = await readFile(path, 'utf8').catch(() => null);
  if (raw === null) return null;
  try {
    return readManifest(JSON.parse(raw) as unknown);
  } catch {
    return null;
  }
}

function stageDirectory(rootDirectory: string, id: string): string {
  return join(rootDirectory, COMPLETED_DIRECTORY_NAME, id);
}

function isStageId(value: string): boolean {
  return STAGE_ID_PATTERN.test(value);
}

function isContainedPath(rootDirectory: string, candidatePath: string): boolean {
  const containedPath = relative(rootDirectory, candidatePath);
  return containedPath !== ''
    && containedPath !== '..'
    && !containedPath.startsWith(`..${sep}`)
    && !isAbsolute(containedPath);
}

async function readStageNamespace(rootDirectory: string, name: string): Promise<string | null> {
  const canonicalRoot = await realpath(rootDirectory).catch(missingStageEntry);
  if (!canonicalRoot) return null;

  const namespacePath = join(canonicalRoot, name);
  const namespaceStat = await lstat(namespacePath).catch(missingStageEntry);
  if (!namespaceStat) return null;
  if (!namespaceStat.isDirectory() || namespaceStat.isSymbolicLink()) throw new Error('Invalid attachment stage namespace');

  const canonicalNamespace = await realpath(namespacePath).catch(missingStageEntry);
  if (canonicalNamespace && !isContainedPath(canonicalRoot, canonicalNamespace)) {
    throw new Error('Attachment stage namespace is outside its root');
  }
  return canonicalNamespace;
}

function resolveStageNamespace(rootDirectory: string, name: string): Promise<string | null> {
  return readStageNamespace(rootDirectory, name).catch(() => null);
}

/** Private storage projection. Finalization is not proof of submission or delivery. */
export async function readStorageComposerMediaStageFacts(input: Readonly<{ activeServerDir: string }>): Promise<readonly Readonly<{
  path: string;
  state: 'closed' | 'in_use' | 'unknown';
}>[]> {
  const rootDirectory = join(input.activeServerDir, 'composer-media-stages');
  const facts: { path: string; state: 'closed' | 'in_use' | 'unknown' }[] = [];
  for (const name of [COMPLETED_DIRECTORY_NAME, PENDING_DIRECTORY_NAME]) {
    const namespace = await resolveStageNamespace(rootDirectory, name);
    if (!namespace) continue;
    const entries = await readdir(namespace, { withFileTypes: true });
    const stageEntries = entries.filter((entry) => entry.isDirectory() && !entry.isSymbolicLink() && isStageId(entry.name));
    const batch = await mapWithConcurrency(stageEntries, STAGE_FS_CONCURRENCY, async (entry) => {
      const path = join(namespace, entry.name);
      let state: 'closed' | 'in_use' | 'unknown' = 'unknown';
      if (name === COMPLETED_DIRECTORY_NAME) {
        const manifest = await readBoundedManifest(join(path, MANIFEST_FILE_NAME));
        if (manifest?.handle.id === entry.name) {
          const claim = await readStageClaim(path);
          if (claim === 'unattachedRelease') state = 'closed';
          else if (claim !== null && claim !== 'corrupt') state = 'in_use';
        }
      }
      return { path, state };
    });
    facts.push(...batch);
  }
  return facts;
}

async function removeStageEntryFromNamespace(namespaceDirectory: string, id: string): Promise<void> {
  if (!isStageId(id)) return;
  const entryPath = join(namespaceDirectory, id);
  if (!isContainedPath(namespaceDirectory, entryPath)) return;

  const entryStat = await lstat(entryPath).catch(() => null);
  if (!entryStat?.isDirectory() || entryStat.isSymbolicLink()) return;

  const canonicalEntry = await realpath(entryPath).catch(() => null);
  if (!canonicalEntry || !isContainedPath(namespaceDirectory, canonicalEntry)) return;
  await rm(canonicalEntry, { recursive: true, force: true }).catch(() => undefined);
}

async function sweepCompletedStages(input: Readonly<{
  rootDirectory: string;
  now: number;
  orphanTtlMs: number;
}>): Promise<void> {
  const completedDirectory = await resolveStageNamespace(input.rootDirectory, COMPLETED_DIRECTORY_NAME);
  if (!completedDirectory) return;

  const entries = await readdir(completedDirectory, { withFileTypes: true }).catch(() => []);
  const candidates = entries.filter((entry) => entry.isDirectory() && !entry.isSymbolicLink() && isStageId(entry.name));
  await mapWithConcurrency(candidates, STAGE_FS_CONCURRENCY, async (entry) => {
    const entryPath = join(completedDirectory, entry.name);
    const entryStat = await lstat(entryPath).catch(() => null);
    if (!entryStat?.isDirectory() || entryStat.isSymbolicLink() || !Number.isFinite(entryStat.mtimeMs)) {
      return;
    }

    const manifest = await readBoundedManifest(join(entryPath, MANIFEST_FILE_NAME));
    const createdAtMs = manifest?.handle.id === entry.name
      ? manifest.createdAtMs
      : entryStat.mtimeMs;
    if (!isExpired(createdAtMs, input.now, input.orphanTtlMs)) {
      return;
    }
    const claim = await readStageClaim(entryPath);
    if (claim === 'corrupt') return;
    if (claim !== null && claim !== 'unattachedRelease') return;
    await removeStageEntryFromNamespace(completedDirectory, entry.name);
  });
}

async function sweepPendingStages(input: Readonly<{
  rootDirectory: string;
  now: number;
  orphanTtlMs: number;
}>): Promise<void> {
  const pendingDirectory = await resolveStageNamespace(input.rootDirectory, PENDING_DIRECTORY_NAME);
  if (!pendingDirectory) return;

  const entries = await readdir(pendingDirectory, { withFileTypes: true }).catch(() => []);
  const candidates = entries.filter((entry) => entry.isDirectory() && !entry.isSymbolicLink() && isStageId(entry.name));
  await mapWithConcurrency(candidates, STAGE_FS_CONCURRENCY, async (entry) => {
    const entryPath = join(pendingDirectory, entry.name);
    const entryStat = await lstat(entryPath).catch(() => null);
    if (
      !entryStat?.isDirectory()
      || entryStat.isSymbolicLink()
      || !Number.isFinite(entryStat.mtimeMs)
      || !isExpired(entryStat.mtimeMs, input.now, input.orphanTtlMs)
    ) {
      return;
    }
    await removeStageEntryFromNamespace(pendingDirectory, entry.name);
  });
}

async function sweepExpiredOrphanedStages(input: Readonly<{
  rootDirectory: string;
  now: () => number;
  orphanTtlMs: number;
}>): Promise<void> {
  const currentTime = input.now();
  if (!Number.isFinite(currentTime)) return;
  await Promise.all([
    sweepCompletedStages({
      rootDirectory: input.rootDirectory,
      now: currentTime,
      orphanTtlMs: input.orphanTtlMs,
    }),
    sweepPendingStages({
      rootDirectory: input.rootDirectory,
      now: currentTime,
      orphanTtlMs: input.orphanTtlMs,
    }),
  ]);
}

export async function runComposerMediaStageStartupMaintenance(input: Readonly<{
  rootDirectory: string;
  now?: () => number;
  orphanTtlMs?: number;
}>): Promise<void> {
  await sweepExpiredOrphanedStages({
    rootDirectory: input.rootDirectory,
    now: input.now ?? Date.now,
    orphanTtlMs: Math.max(
      1,
      Math.floor(input.orphanTtlMs ?? COMPOSER_MEDIA_STAGE_ORPHAN_TTL_MS),
    ),
  });
}

function isExpired(createdAtMs: number, now: number, orphanTtlMs: number): boolean {
  return now >= createdAtMs + orphanTtlMs;
}

function createCanonicalHandle(input: Readonly<{
  id: string;
  executionTarget: SessionExecutionTargetV1;
  owner: PluginContributionIdentityV1;
  mediaKind: ComposerContentMediaKindV1;
  mimeType: ComposerContentMimeTypeV1;
  name: string;
  sizeBytes: number;
  sha256: string;
}>): ComposerContentHandleV1 | null {
  const sanitizedName = sanitizeSessionMediaFileName(input.name, 'media');
  const parsed = ComposerContentHandleV1Schema.safeParse({
    v: MANIFEST_VERSION,
    id: input.id,
    executionTarget: input.executionTarget,
    owner: input.owner,
    mediaKind: input.mediaKind,
    mimeType: input.mimeType,
    name: sanitizedName,
    sizeBytes: input.sizeBytes,
    sha256: input.sha256,
  });
  return parsed.success ? parsed.data : null;
}

export function createComposerMediaStageStore(input: Readonly<{
  rootDirectory: string;
  executionTarget: SessionExecutionTargetV1;
  now?: () => number;
  orphanTtlMs?: number;
}>): ComposerMediaStageStore {
  const now = input.now ?? Date.now;
  const orphanTtlMs = Math.max(1, Math.floor(input.orphanTtlMs ?? COMPOSER_MEDIA_STAGE_ORPHAN_TTL_MS));
  const completedDirectory = join(input.rootDirectory, COMPLETED_DIRECTORY_NAME);
  const pendingDirectory = join(input.rootDirectory, PENDING_DIRECTORY_NAME);

  const removeStage = async (id: string): Promise<void> => {
    const canonicalCompletedDirectory = await resolveStageNamespace(
      input.rootDirectory,
      COMPLETED_DIRECTORY_NAME,
    );
    if (!canonicalCompletedDirectory) return;
    await removeStageEntryFromNamespace(canonicalCompletedDirectory, id);
  };

  const inspectOrdinaryStage = async (value: ComposerAttachmentStageHandleV1, accountId: string) => {
    const handle = ComposerAttachmentStageHandleV1Schema.safeParse(value);
    if (!handle.success || !isStageId(handle.data.id)) return unavailable('corrupt');
    if (!await namesStageExecutionTarget(handle.data.executionTarget, input.executionTarget)) return unavailable('targetMismatch');
    try {
      const namespace = await readStageNamespace(input.rootDirectory, COMPLETED_DIRECTORY_NAME);
      if (!namespace) return unavailable('notFound');
      const directory = join(namespace, handle.data.id);
      const stat = await lstat(directory).catch(missingStageEntry);
      if (!stat) return unavailable('notFound');
      if (!stat.isDirectory()) return unavailable('corrupt');
      const manifest = await readBoundedManifest(join(directory, MANIFEST_FILE_NAME));
      if (!manifest || !('accountId' in manifest)) return unavailable('corrupt');
      if (manifest.accountId !== accountId) return unavailable('ownerMismatch');
      if (JSON.stringify(manifest.handle) !== JSON.stringify(handle.data)) return unavailable('corrupt');
      const claim = await readStageClaim(directory);
      if (claim === 'corrupt') return unavailable('corrupt');
      if (claim === 'unattachedRelease' || (claim && !('accountId' in claim))) return unavailable('claimedElsewhere');
      return { status: 'ready' as const, directory, manifest, claim };
    } catch {
      return unavailable('corrupt');
    }
  };

  const readFolder = async (stage: OrdinaryStageManifest, path: string) => {
    if (stage.layoutSizeBytes === undefined || !await isRegularContentFile(path, stage.layoutSizeBytes)) return null;
    try {
      const bytes = await readFile(path);
      if (createHash('sha256').update(bytes).digest('hex') !== stage.handle.sha256) return null;
      const parsed = ComposerAttachmentStageFolderV1Schema.safeParse(JSON.parse(bytes.toString('utf8')));
      return parsed.success ? parsed.data : null;
    } catch {
      return null;
    }
  };

  const publishOrdinaryStage = async (
    manifest: OrdinaryStageManifest,
    prepare: (directory: string) => Promise<void>,
    claimant?: OrdinaryAttachmentClaimantV1,
  ): Promise<void> => {
    await mkdir(pendingDirectory, { recursive: true });
    const pending = await resolveStageNamespace(input.rootDirectory, PENDING_DIRECTORY_NAME);
    if (!pending) throw new Error('Attachment staging directory is unavailable');
    const directory = join(pending, randomUUID());
    await mkdir(directory);
    try {
      await prepare(directory);
      await writeFile(join(directory, MANIFEST_FILE_NAME), JSON.stringify(manifest), { flag: 'wx' });
      if (claimant) await writeFile(join(directory, CLAIM_FILE_NAME), JSON.stringify(claimant), { flag: 'wx' });
      await mkdir(completedDirectory, { recursive: true });
      const completed = await resolveStageNamespace(input.rootDirectory, COMPLETED_DIRECTORY_NAME);
      if (!completed) throw new Error('Completed attachment staging directory is unavailable');
      await rename(directory, join(completed, manifest.handle.id));
    } finally {
      await rm(directory, { recursive: true, force: true }).catch(() => undefined);
    }
  };

  const linkFolderFiles = async (folder: ComposerAttachmentStageFolderV1, directory: string,
    sourcePath: (file: ComposerAttachmentStageFolderV1['entries'][number]['file']) => Promise<string>) => {
    const filesPath = join(directory, ATTACHMENT_FILES_DIRECTORY);
    await mkdir(filesPath);
    const seen = new Set<string>();
    for (const { file } of folder.entries) {
      if (seen.has(file.id)) continue;
      seen.add(file.id);
      const source = await sourcePath(file);
      await linkStageSource(source, join(filesPath, file.id), file.sizeBytes);
    }
  };

  const readAttachment: ComposerMediaStageStore['readAttachment'] = async ({ handle, claimant }) => {
    const named = (result: StageUnavailable, name = handle.name) => ({ ...result, name });
    const checked = OrdinaryAttachmentClaimantV1Schema.safeParse(claimant);
    if (!checked.success) return named(unavailable('corrupt'));
    const stage = await inspectOrdinaryStage(handle, checked.data.accountId);
    if (stage.status !== 'ready') return named(stage);
    if (!stage.claim || !sameClaimant(stage.claim, checked.data)) return named(unavailable('claimedElsewhere'));
    const content = join(stage.directory, CONTENT_FILE_NAME);
    if (handle.kind === 'file') {
      if (!await isRegularContentFile(content, handle.sizeBytes)) return named(unavailable('corrupt'));
      return { status: 'ready', attachment: { kind: 'file', id: handle.id, name: handle.name,
        file: { path: content, sizeBytes: handle.sizeBytes, sha256: handle.sha256 } } };
    }
    const folder = await readFolder(stage.manifest, content);
    const filesPath = join(stage.directory, ATTACHMENT_FILES_DIRECTORY);
    if (!folder || !(await lstat(filesPath).catch(() => null))?.isDirectory()) return named(unavailable('corrupt'));
    const entries = [];
    for (const { file, relativePath } of folder.entries) {
      const path = join(filesPath, file.id);
      if (!await isRegularContentFile(path, file.sizeBytes)) return named(unavailable('corrupt'), file.name);
      entries.push({ relativePath, file: { path, sizeBytes: file.sizeBytes, sha256: file.sha256 } });
    }
    return { status: 'ready', attachment: { kind: 'folder', id: handle.id, name: handle.name, entries,
      directories: folder.directories } };
  };

  const inspectStage = async (request: Readonly<{
    handle: ComposerContentHandleV1;
    executionTarget: SessionExecutionTargetV1;
    owner: PluginContributionIdentityV1;
    claimant?: ComposerMediaStageClaimant;
    contentCheck?: 'size' | 'deferred';
  }>): Promise<ComposerMediaStageInspection> => {
    const handle = ComposerContentHandleV1Schema.safeParse(request.handle);
    if (!handle.success) return unavailable('corrupt');
    if (!await namesStageExecutionTarget(request.executionTarget, input.executionTarget)
      || !await namesStageExecutionTarget(handle.data.executionTarget, input.executionTarget)) {
      return unavailable('targetMismatch');
    }
    if (!sameOwner(request.owner, handle.data.owner)) return unavailable('ownerMismatch');

    const directory = stageDirectory(input.rootDirectory, handle.data.id);
    const manifest = await readBoundedManifest(join(directory, MANIFEST_FILE_NAME));
    if (!manifest) {
      const exists = await lstat(directory).then(() => true).catch(() => false);
      if (exists) await removeStage(handle.data.id);
      return unavailable(exists ? 'corrupt' : 'notFound');
    }
    if ('accountId' in manifest) return unavailable('ownerMismatch');
    if (isExpired(manifest.createdAtMs, now(), orphanTtlMs)) {
      const claim = await readStageClaim(directory);
      if (claim === 'corrupt') return unavailable('corrupt');
      if (claim !== null && claim !== 'unattachedRelease') {
        const claimant = request.claimant ? readClaimant(request.claimant) : null;
        if (claimant && sameClaimant(claim, claimant)) {
          // Valid claimed stages remain inspectable and exactly releasable; TTL
          // cleanup only owns unattached or explicitly unattached-release stages.
        } else {
          return unavailable('expired');
        }
      } else {
        await removeStage(handle.data.id);
        return unavailable('expired');
      }
    }
    if (!await namesStageExecutionTarget(manifest.handle.executionTarget, input.executionTarget)) {
      await removeStage(handle.data.id);
      return unavailable('corrupt');
    }
    // The caller's opaque claim is untrusted. A foreign or altered claim must
    // never make its real completed stage destructible.
    if (!sameOwner(manifest.handle.owner, request.owner)) return unavailable('ownerMismatch');
    if (JSON.stringify(manifest.handle) !== JSON.stringify(handle.data)) return unavailable('corrupt');

    const filePath = join(directory, CONTENT_FILE_NAME);
    const validContent = request.contentCheck === 'size'
      ? await isRegularContentFile(filePath, manifest.handle.sizeBytes)
      : request.contentCheck === 'deferred' || await verifyContentFile({ path: filePath, handle: manifest.handle });
    if (!validContent) {
      await removeStage(handle.data.id);
      return unavailable('corrupt');
    }
    return {
      status: 'ready',
      handle: manifest.handle,
      filePath,
      mediaKind: manifest.handle.mediaKind,
      mimeType: manifest.handle.mimeType,
      name: manifest.handle.name,
      sizeBytes: manifest.handle.sizeBytes,
      sha256: manifest.handle.sha256,
      ...(manifest.custody === 'submission' ? { isSubmissionSnapshot: true as const } : {}),
    };
  };

  type ReadyInspection = Extract<ComposerMediaStageInspection, { status: 'ready' }>;
  const claimWithInspection = async (request: Readonly<{
    handle: ComposerContentHandleV1;
    executionTarget: SessionExecutionTargetV1;
    owner: PluginContributionIdentityV1;
    claimant: ComposerMediaStageClaimant;
    contentCheck?: 'deferred';
  }>): Promise<
    | Readonly<{ status: 'claimed'; newlyAcquired: boolean; inspected: ReadyInspection }>
    | Extract<ComposerMediaStageInspection, { status: 'unavailable' }>
  > => {
    const claimant = readClaimant(request.claimant);
    if (!claimant) return unavailable('corrupt');
    const inspected = await inspectStage(request);
    if (inspected.status !== 'ready') return inspected;

    const directory = stageDirectory(input.rootDirectory, inspected.handle.id);
    const existing = await readStageClaim(directory);
    if (existing === 'corrupt') return unavailable('corrupt');
    if (existing === 'unattachedRelease') return unavailable('claimedElsewhere');
    if (existing) {
      return sameClaimant(existing, claimant)
        ? { status: 'claimed', newlyAcquired: false, inspected }
        : unavailable('claimedElsewhere');
    }

    // Each contender writes complete private bytes first. The hard-link is the
    // one atomic first-claim decision; a loser reads the winner and succeeds
    // only when it names the exact same Composer attachment.
    const candidatePath = join(directory, `.claim-${randomUUID()}.json`);
    let newlyAcquired = false;
    try {
      await writeFile(candidatePath, JSON.stringify(claimant), { encoding: 'utf8', flag: 'wx' });
      await link(candidatePath, join(directory, CLAIM_FILE_NAME));
      newlyAcquired = true;
    } catch {
      // A concurrent first claimant is expected. All other failures are
      // adjudicated by reading the canonical claim below.
    } finally {
      await rm(candidatePath, { force: true }).catch(() => undefined);
    }
    const admitted = await readStageClaim(directory);
    if (admitted === 'corrupt' || admitted === null) return unavailable('corrupt');
    if (admitted === 'unattachedRelease') return unavailable('claimedElsewhere');
    return sameClaimant(admitted, claimant)
      ? { status: 'claimed', newlyAcquired, inspected }
      : unavailable('claimedElsewhere');
  };

  const claim: ComposerMediaStageStore['claim'] = async (request) => {
    const result = await claimWithInspection(request);
    return result.status === 'claimed'
      ? { status: 'claimed', newlyAcquired: result.newlyAcquired }
      : result;
  };

  const inspectForFinalization: ComposerMediaStageStore['inspectForFinalization'] = async (request) => {
    if (request.claimant) {
      const claimed = await claimWithInspection({ ...request, claimant: request.claimant });
      if (claimed.status !== 'claimed') return claimed;
      return claimed.inspected;
    }
    return await inspectStage(request);
  };

  const forkClaimForSubmission: ComposerMediaStageStore['forkClaimForSubmission'] = async (request) => {
    const sourceHandle = ComposerContentHandleV1Schema.safeParse(request.handle);
    const sourceClaimant = readClaimant(request.sourceClaimant);
    const destinationClaimant = readClaimant(request.destinationClaimant);
    const messageLocalId = PendingLocalIdSchema.safeParse(request.messageLocalId);
    if (!sourceHandle.success || !sourceClaimant || !destinationClaimant || !messageLocalId.success) return unavailable('corrupt');
    if (!await namesStageExecutionTarget(request.executionTarget, input.executionTarget)
      || !await namesStageExecutionTarget(sourceHandle.data.executionTarget, input.executionTarget)) return unavailable('targetMismatch');
    if (!sameOwner(request.owner, sourceHandle.data.owner)) return unavailable('ownerMismatch');

    const forkId = deterministicStageId(createCanonicalJsonSigningInput({
      domain: 'composer-media-stage-submission-fork-v1',
      sourceHandle: sourceHandle.data,
      sourceClaimant,
      destinationClaimant,
      messageLocalId: messageLocalId.data,
    }));
    const forkHandle = createCanonicalHandle({
      id: forkId,
      executionTarget: sourceHandle.data.executionTarget,
      owner: sourceHandle.data.owner,
      mediaKind: sourceHandle.data.mediaKind,
      mimeType: sourceHandle.data.mimeType,
      name: sourceHandle.data.name,
      sizeBytes: sourceHandle.data.sizeBytes,
      sha256: sourceHandle.data.sha256,
    });
    if (!forkHandle) return unavailable('corrupt');

    const forkDirectory = stageDirectory(input.rootDirectory, forkId);
    const existingFork = await inspectStage({
      handle: forkHandle,
      executionTarget: request.executionTarget,
      owner: request.owner,
      claimant: destinationClaimant,
    });
    if (existingFork.status === 'ready') {
      const existingClaim = await readStageClaim(forkDirectory);
      if (existingClaim === 'corrupt') return unavailable('corrupt');
      if (!existingClaim || existingClaim === 'unattachedRelease' || !sameClaimant(existingClaim, destinationClaimant)) {
        return unavailable('claimedElsewhere');
      }
      const sourceManifest = await readBoundedManifest(join(stageDirectory(input.rootDirectory, sourceHandle.data.id), MANIFEST_FILE_NAME));
      const sourceIsSubmissionSnapshot = sourceManifest && !('accountId' in sourceManifest)
        && sourceManifest.handle.id === sourceHandle.data.id && sourceManifest.custody === 'submission';
      return {
        status: 'claimed',
        newlyAcquired: false,
        handle: existingFork.handle,
        filePath: existingFork.filePath,
        ...(sourceIsSubmissionSnapshot ? { sourceIsSubmissionSnapshot: true as const } : {}),
      };
    }
    if (existingFork.reason !== 'notFound') return existingFork;

    // A retry rejoins the verified deterministic fork above even after the
    // mutable draft releases its original. Only a first capture needs source custody.
    // Skip redundant pre-copy full-file hashing: copyAndVerifyContentFile streams,
    // hashes, and MIME-sniffs the exact copied source bytes in a single pass below.
    let sourceInspection: ComposerMediaStageInspection;
    if (sameClaimant(sourceClaimant, destinationClaimant)) {
      const claimed = await claimWithInspection({
        handle: sourceHandle.data,
        executionTarget: request.executionTarget,
        owner: request.owner,
        claimant: sourceClaimant,
        contentCheck: 'deferred',
      });
      if (claimed.status !== 'claimed') return claimed;
      sourceInspection = claimed.inspected;
    } else {
      sourceInspection = await inspectStage({ ...request, claimant: sourceClaimant, contentCheck: 'deferred' });
    }
    if (sourceInspection.status !== 'ready') return sourceInspection;
    const sourceClaim = await readStageClaim(stageDirectory(input.rootDirectory, sourceInspection.handle.id));
    if (sourceClaim === 'corrupt') return unavailable('corrupt');
    if (!sourceClaim || sourceClaim === 'unattachedRelease' || !sameClaimant(sourceClaim, sourceClaimant)) {
      return unavailable('claimedElsewhere');
    }

    const pendingStageDirectory = join(pendingDirectory, randomUUID());
    const sourceSnapshotFlag = sourceInspection.isSubmissionSnapshot === true
      ? { sourceIsSubmissionSnapshot: true as const }
      : {};
    try {
      await mkdir(pendingDirectory, { recursive: true });
      await mkdir(completedDirectory, { recursive: true });
      await mkdir(pendingStageDirectory);
      const contentPath = join(pendingStageDirectory, CONTENT_FILE_NAME);
      const copied = await copyAndVerifyContentFile({
        sourcePath: sourceInspection.filePath,
        destinationPath: contentPath,
        handle: forkHandle,
      });
      if (copied !== 'ok') {
        await rm(pendingStageDirectory, { recursive: true, force: true });
        if (copied === 'source_corrupt') await removeStage(sourceInspection.handle.id);
        return unavailable('corrupt');
      }
      const manifest: ComposerMediaStageManifest = {
        v: MANIFEST_VERSION,
        createdAtMs: now(),
        handle: forkHandle,
        custody: 'submission',
      };
      await writeFile(join(pendingStageDirectory, MANIFEST_FILE_NAME), JSON.stringify(manifest), {
        encoding: 'utf8',
        flag: 'wx',
      });
      await writeFile(join(pendingStageDirectory, CLAIM_FILE_NAME), JSON.stringify(destinationClaimant), {
        encoding: 'utf8',
        flag: 'wx',
      });
      await rename(pendingStageDirectory, forkDirectory);
    } catch {
      await rm(pendingStageDirectory, { recursive: true, force: true }).catch(() => undefined);
      const retry = await inspectStage({
        handle: forkHandle,
        executionTarget: request.executionTarget,
        owner: request.owner,
        claimant: destinationClaimant,
      });
      if (retry.status !== 'ready') return retry;
      const retryClaim = await readStageClaim(forkDirectory);
      if (retryClaim === 'corrupt') return unavailable('corrupt');
      if (!retryClaim || retryClaim === 'unattachedRelease' || !sameClaimant(retryClaim, destinationClaimant)) {
        return unavailable('claimedElsewhere');
      }
      return { status: 'claimed', newlyAcquired: false, handle: retry.handle, filePath: retry.filePath, ...sourceSnapshotFlag };
    }
    return { status: 'claimed', newlyAcquired: true, handle: forkHandle, filePath: join(forkDirectory, CONTENT_FILE_NAME), ...sourceSnapshotFlag };
  };

  const releaseOrdinaryClaim = async (
    handle: ComposerAttachmentStageHandleV1,
    claimant: OrdinaryAttachmentClaimantV1,
  ): Promise<ComposerMediaStageReleaseResult> => {
    const stage = await inspectOrdinaryStage(handle, claimant.accountId);
    if (stage.status !== 'ready') return stage;
    if (!stage.claim || !sameClaimant(stage.claim, claimant)) return unavailable('claimedElsewhere');
    try {
      await rm(stage.directory, { recursive: true, force: true });
      return { status: 'released' };
    } catch {
      return unavailable('corrupt');
    }
  };

  return {
    finalizeAttachmentUpload: async (request) => {
      const handle = ComposerAttachmentStageHandleV1Schema.safeParse({
        kind: request.kind, v: 1, id: randomUUID(), executionTarget: request.executionTarget,
        name: request.name, sizeBytes: request.sizeBytes, sha256: request.sha256,
      });
      if (!handle.success || !request.accountId) return failure('invalid_metadata', 'Invalid Composer attachment metadata');
      if (!await namesStageExecutionTarget(handle.data.executionTarget, input.executionTarget)) {
        return failure('target_mismatch', 'Composer attachment target does not match target daemon');
      }
      if (!await isRegularContentFile(request.tempPath, handle.data.sizeBytes)) {
        return failure('source_corrupt', 'Composer attachment bytes do not match declared metadata');
      }
      const manifest: OrdinaryStageManifest = { v: MANIFEST_VERSION, createdAtMs: now(), accountId: request.accountId,
        handle: handle.data, ...(request.kind === 'folder' ? { layoutSizeBytes: request.sizeBytes } : {}) };
      const layout = request.kind === 'folder' ? await readFolder(manifest, request.tempPath) : null;
      if (request.kind === 'folder' && !layout) return failure('invalid_metadata', 'Invalid Composer attachment folder');
      const stagedHandle = layout
        ? { ...handle.data, sizeBytes: layout.entries.reduce((size, entry) => size + entry.file.sizeBytes, 0) }
        : handle.data;
      if (!Number.isSafeInteger(stagedHandle.sizeBytes)) return failure('invalid_metadata', 'Invalid Composer attachment size');
      try {
        await publishOrdinaryStage({ ...manifest, handle: stagedHandle }, async directory => {
          const content = join(directory, CONTENT_FILE_NAME);
          await copyFile(request.tempPath, content);
          if (!await verifyContentFile({ path: content, handle: handle.data })) throw new Error('Invalid attachment bytes');
          if (layout) await linkFolderFiles(layout, directory, async file => {
            const source = await inspectOrdinaryStage(file, request.accountId);
            if (source.status !== 'ready' || source.claim || isExpired(source.manifest.createdAtMs, now(), orphanTtlMs)) {
              throw new Error('Attachment file is unavailable');
            }
            return join(source.directory, CONTENT_FILE_NAME);
          });
        });
        return { success: true, handle: stagedHandle };
      } catch {
        return failure('stage_unavailable', 'Unable to finalize Composer attachment stage');
      }
    },
    claimAttachment: async ({ handle, claimant, sourceClaimant }) => {
      const checked = OrdinaryAttachmentClaimantV1Schema.safeParse(claimant);
      if (!checked.success) return unavailable('corrupt');
      const from = sourceClaimant && OrdinaryAttachmentClaimantV1Schema.safeParse(sourceClaimant);
      if (from && (!from.success || from.data.accountId !== checked.data.accountId)) return unavailable('ownerMismatch');
      const source = await inspectOrdinaryStage(handle, checked.data.accountId);
      if (source.status === 'ready' && source.claim && sameClaimant(source.claim, checked.data)) {
        return { status: 'claimed', handle };
      }
      const fork = { ...handle, id: deterministicStageId(createCanonicalJsonSigningInput({
        domain: 'composer-attachment-stage-schedule-v1', handle, claimant: checked.data,
      })) };
      const recoverClaim = async () => {
        const existing = await inspectOrdinaryStage(fork, checked.data.accountId);
        return existing.status === 'ready' && existing.claim && sameClaimant(existing.claim, checked.data)
          ? { status: 'claimed' as const, handle: fork } : null;
      };
      const existing = await recoverClaim();
      if (existing) return existing;
      if (source.status !== 'ready') return source;
      if (source.claim && (!from?.success || !sameClaimant(source.claim, from.data))) return unavailable('claimedElsewhere');
      if (!source.claim && from) return unavailable('notFound');
      if (!source.claim && isExpired(source.manifest.createdAtMs, now(), orphanTtlMs)) return unavailable('expired');
      try {
        await publishOrdinaryStage({ ...source.manifest, handle: fork, createdAtMs: now() }, async directory => {
          const transferredContent = join(directory, CONTENT_FILE_NAME);
          await linkStageSource(join(source.directory, CONTENT_FILE_NAME), transferredContent,
            source.manifest.layoutSizeBytes ?? handle.sizeBytes);
          if (handle.kind === 'folder') {
            const folder = await readFolder(source.manifest, transferredContent);
            if (!folder) throw new Error('Attachment folder is unavailable');
            const filesPath = join(source.directory, ATTACHMENT_FILES_DIRECTORY);
            if (!(await statStageSource(filesPath)).isDirectory()) throw new Error('Attachment folder is unavailable');
            await linkFolderFiles(folder, directory, async file => join(filesPath, file.id));
          }
        }, checked.data);
        return { status: 'claimed', handle: fork };
      } catch (error) {
        return await recoverClaim() ?? unavailable(error instanceof StageSourceAbsentError ? 'notFound' : 'corrupt');
      }
    },
    readAttachment,
    releaseDraftAttachment: async ({ handle, claimant }) => {
      const checked = OrdinaryAttachmentClaimantV1Schema.safeParse(claimant);
      if (!checked.success || !('draftId' in checked.data)) return unavailable('claimedElsewhere');
      return releaseOrdinaryClaim(handle, checked.data);
    },
    listScheduledAttachmentClaims: async (accountId) => {
      const completed = await resolveStageNamespace(input.rootDirectory, COMPLETED_DIRECTORY_NAME);
      const claims = new Map<string, ComposerAttachmentStageHandleV1[]>();
      if (!completed) return claims;

      const entries = await readdir(completed, { withFileTypes: true });
      const candidates = entries.filter(entry => entry.isDirectory() && !entry.isSymbolicLink() && isStageId(entry.name));
      await mapWithConcurrency(candidates, STAGE_FS_CONCURRENCY, async (entry) => {
        const directory = join(completed, entry.name);
        const claim = await readStageClaim(directory);
        if (!claim || typeof claim !== 'object' || !('automationId' in claim) || claim.accountId !== accountId) return;
        const manifest = await readBoundedManifest(join(directory, MANIFEST_FILE_NAME));
        if (!manifest || !('accountId' in manifest) || manifest.accountId !== accountId
          || manifest.handle.id !== entry.name || !await namesStageExecutionTarget(manifest.handle.executionTarget, input.executionTarget)) return;

        const handles = claims.get(claim.automationId);
        if (handles) handles.push(manifest.handle);
        else claims.set(claim.automationId, [manifest.handle]);
      });
      return claims;
    },
    releaseScheduledAttachment: async ({ handle, claimant, confirmation }) => {
      const checked = ScheduledAttachmentClaimantV1Schema.safeParse(claimant);
      if (!checked.success || confirmation?.status !== 'removed' || !sameClaimant(confirmation, checked.data)) {
        return unavailable('claimedElsewhere');
      }
      return releaseOrdinaryClaim(handle, checked.data);
    },
    finalizeUpload: async (request) => {
      const sizeBytes = readPositiveSafeInteger(request.sizeBytes);
      const sha256 = normalizeSha256(request.sha256);
      if (!sizeBytes || !sha256) return failure('invalid_metadata', 'Invalid Composer media metadata');
      if (!await namesStageExecutionTarget(request.executionTarget, input.executionTarget)) {
        return failure('target_mismatch', 'Composer media stage target does not match target daemon');
      }
      const handle = createCanonicalHandle({
        id: randomUUID(),
        executionTarget: request.executionTarget,
        owner: request.owner,
        mediaKind: request.mediaKind,
        mimeType: request.mimeType,
        name: request.name,
        sizeBytes,
        sha256,
      });
      if (!handle || sessionMediaKindForMimeType(normalizeSupportedMimeType(handle.mimeType)) !== handle.mediaKind) {
        return failure('invalid_metadata', 'Invalid Composer media metadata');
      }
      const tempStat = await lstat(request.tempPath).catch(() => null);
      if (!tempStat || !tempStat.isFile() || tempStat.isSymbolicLink() || tempStat.size !== handle.sizeBytes) {
        return failure('source_corrupt', 'Composer media bytes do not match declared metadata');
      }

      const pendingStageDirectory = join(pendingDirectory, randomUUID());
      const destinationDirectory = stageDirectory(input.rootDirectory, handle.id);
      let createdPendingStageDirectory = false;
      try {
        const contentPath = join(pendingStageDirectory, CONTENT_FILE_NAME);
        const copied = await copyAndVerifyContentFile({
          sourcePath: request.tempPath,
          destinationPath: contentPath,
          prepareDestination: async () => {
            await mkdir(pendingDirectory, { recursive: true });
            await mkdir(pendingStageDirectory);
            createdPendingStageDirectory = true;
          },
          handle,
        });
        if (copied === 'source_corrupt') {
          if (createdPendingStageDirectory) {
            await rm(pendingStageDirectory, { recursive: true, force: true });
          }
          return failure('source_corrupt', 'Composer media bytes do not match declared metadata');
        }
        if (copied !== 'ok') {
          if (createdPendingStageDirectory) {
            await rm(pendingStageDirectory, { recursive: true, force: true });
          }
          return failure('stage_unavailable', 'Unable to finalize Composer media stage');
        }
        const manifest: ComposerMediaStageManifest = {
          v: MANIFEST_VERSION,
          createdAtMs: now(),
          handle,
        };
        await writeFile(
          join(pendingStageDirectory, MANIFEST_FILE_NAME),
          JSON.stringify(manifest),
          { encoding: 'utf8', flag: 'wx' },
        );
        await mkdir(completedDirectory, { recursive: true });
        await rename(pendingStageDirectory, destinationDirectory);
        return { success: true, handle };
      } catch {
        if (createdPendingStageDirectory) {
          await rm(pendingStageDirectory, { recursive: true, force: true }).catch(() => undefined);
        }
        return failure('stage_unavailable', 'Unable to finalize Composer media stage');
      }
    },
    claim,
    inspectForDownload: request => inspectStage({ ...request, contentCheck: 'size' }),
    inspectForFinalization,
    forkClaimForSubmission,
    release: async (request) => {
      const inspected = await inspectStage(request);
      if (inspected.status !== 'ready') return inspected;
      const existingClaim = await readStageClaim(stageDirectory(input.rootDirectory, inspected.handle.id));
      if (existingClaim === 'corrupt') return unavailable('corrupt');
      if (request.claimant) {
        const claimant = readClaimant(request.claimant);
        if (!claimant) return unavailable('corrupt');
        if (existingClaim === null) {
          const claimed = await claim({ ...request, claimant });
          if (claimed.status !== 'claimed') return claimed;
        } else if (existingClaim === 'unattachedRelease') {
          return unavailable('claimedElsewhere');
        } else if (!sameClaimant(existingClaim, claimant)) {
          // A different host-created attachment identity never deletes the
          // stage. The same identity may legitimately carry a different
          // Composer location after draft admission.
          return unavailable('claimedElsewhere');
        }
      } else {
        if (existingClaim !== null) return unavailable('claimedElsewhere');
        const directory = stageDirectory(input.rootDirectory, inspected.handle.id);
        const candidatePath = join(directory, `.release-${randomUUID()}.json`);
        try {
          await writeFile(candidatePath, JSON.stringify({ unattachedRelease: true }), {
            encoding: 'utf8',
            flag: 'wx',
          });
          await link(candidatePath, join(directory, CLAIM_FILE_NAME));
        } catch {
          // A concurrent attachment claim is adjudicated below.
        } finally {
          await rm(candidatePath, { force: true }).catch(() => undefined);
        }
        const admitted = await readStageClaim(directory);
        if (admitted !== 'unattachedRelease') {
          return admitted === 'corrupt' || admitted === null
            ? unavailable('corrupt')
            : unavailable('claimedElsewhere');
        }
      }
      await removeStage(inspected.handle.id);
      return { status: 'released' };
    },
  };
}

/**
 * Production callers use this factory instead of deriving an active-server
 * path themselves. The completed-stage root is one daemon-owned namespace.
 */
export function createActiveDaemonComposerMediaStageStore(input: Readonly<{
  machineId: string;
}>): ComposerMediaStageStore {
  return createComposerMediaStageStore({
    rootDirectory: join(configuration.activeServerDir, 'composer-media-stages'),
    executionTarget: {
      serverId: configuration.activeServerId,
      get machineId() { return input.machineId; },
    },
  });
}

export async function runActiveDaemonComposerMediaStageStartupMaintenance(): Promise<void> {
  await runComposerMediaStageStartupMaintenance({
    rootDirectory: join(configuration.activeServerDir, 'composer-media-stages'),
  });
}
