import { createHash, randomUUID } from 'node:crypto';
import { currentWorkspaceSource } from '@/workspaces/source/workspaceSource';
import { tmpdir } from 'node:os';
import { dirname, extname, join } from 'node:path';

import { configuration } from '@/configuration';
import type { FilesystemAccessPolicy } from '@/rpc/handlers/fileSystem/accessPolicy/filesystemAccessPolicy';
import type { TransferPathAllowanceRegistry } from '@/transfers/targets/createTransferPathAllowanceRegistry';
import { ensureSessionMediaIgnoreRule } from '@/transfers/targets/ensureSessionMediaIgnoreRule';
import {
  DEFAULT_SESSION_MEDIA_TRANSFER_CONFIG,
  persistedSessionMediaCategoryToTransferCategory,
  resolveConfiguredSessionMediaTransferTarget,
  type SessionMediaTransferConfig,
} from '@/transfers/targets/resolveSessionMediaTransferTarget';
import { resolveWorkspaceFileUploadTarget } from '@/transfers/targets/resolveWorkspaceFileUploadTarget';

import type { SessionMediaIngestionSource, SessionMediaItemV1, SessionMediaOrigin } from './_types';
import { checkSessionMediaBudgets, type SessionMediaBudgetTracker } from './budget';
import { readSessionMediaImageDimensions } from './imageInspection';
import {
  extensionForSessionMediaMimeType,
  isSessionMediaImageMimeType,
  sessionMediaKindForMimeType,
  type SupportedSessionMediaMimeType,
} from './mime';
import {
  sanitizeSessionMediaIdentifier,
  sanitizeSessionMediaFileName,
  withSessionMediaFileExtension,
} from './names';
import { buildSessionMediaFilePath, buildSessionMediaStoredFileName, normalizeSessionMediaPathId } from '@happier-dev/protocol/sessions/messages/sessionMediaV1';
import {
  prepareSource,
  resolveSourceSuggestedName,
  type PreparedMediaSource,
  type SessionMediaProviderFileDownloadResult,
} from './source';

export {
  createSessionMediaBudgetTracker,
  garbageCollectSessionMedia,
  type GarbageCollectSessionMediaResult,
  type SessionMediaBudgetTracker,
} from './budget';
export type { SessionMediaProviderFileDownloadResult } from './source';

export type PersistSessionMediaInput = Readonly<{
  sessionId: string;
  messageLocalId: string;
  role: 'input' | 'output';
  category: 'attachment' | 'generated' | 'tool-artifact';
  source: SessionMediaIngestionSource;
  origin: SessionMediaOrigin;
  suggestedName?: string;
  createdAtMs?: number;
}>;

export type PersistSessionMediaResult =
  | Readonly<{ success: true; item: SessionMediaItemV1; created: boolean }>
  | Readonly<{ success: false; code: string; error: string }>;

function failure(code: string, error: string): Extract<PersistSessionMediaResult, { success: false }> {
  return { success: false, code, error };
}

function isFailure(value: PreparedMediaSource | Extract<PersistSessionMediaResult, { success: false }>): value is Extract<PersistSessionMediaResult, { success: false }> {
  return 'success' in value && value.success === false;
}

function sanitizeOrigin(origin: SessionMediaOrigin): SessionMediaOrigin {
  const agentId = sanitizeSessionMediaIdentifier(origin.agentId);
  const toolCallId = sanitizeSessionMediaIdentifier(origin.toolCallId);
  const generationId = sanitizeSessionMediaIdentifier(origin.generationId);
  const agentEventId = sanitizeSessionMediaIdentifier(origin.agentEventId);
  const providerFileId = sanitizeSessionMediaIdentifier(origin.providerFileId);
  return {
    source: origin.source,
    ...(agentId ? { agentId } : {}),
    ...(toolCallId ? { toolCallId } : {}),
    ...(generationId ? { generationId } : {}),
    ...(agentEventId ? { agentEventId } : {}),
    ...(providerFileId ? { providerFileId } : {}),
  };
}

async function hashFile(path: string): Promise<string> {
  const hash = createHash('sha256');
  const file = await currentWorkspaceSource().open(path);
  try {
    const chunk = Buffer.allocUnsafe(64 * 1024);
    for (let position = 0; ;) {
      const { bytesRead } = await file.read(chunk, 0, chunk.length, position);
      if (bytesRead === 0) break;
      hash.update(chunk.subarray(0, bytesRead));
      position += bytesRead;
    }
  } finally { await file.close(); }
  return hash.digest('hex');
}

type WritePreparedSourceAtomicResult = 'written' | 'exists-same-hash' | 'exists-different-hash';

async function writePreparedSourceAtomically(input: Readonly<{
  source: PreparedMediaSource;
  destinationPath: string;
  expectedSha256: string;
}>): Promise<WritePreparedSourceAtomicResult> {
  const source = currentWorkspaceSource();
  await source.mkdir(dirname(input.destinationPath), { recursive: true });
  // Exclusive create publishes complete bytes or reports the existing file, as the
  // previous temp-file + hard-link publish did.
  const written = await source.replaceFile({ destPath: input.destinationPath, expectation: null,
    source: { kind: 'bytes', bytes: input.source.bytes } });
  if (written.success) return 'written';
  if (written.errorCode !== 'expected_file_absent') throw Object.assign(new Error(written.error), { code: written.errorCode });
  const existingSha256 = await hashFile(input.destinationPath).catch(() => null);
  return existingSha256 === input.expectedSha256 ? 'exists-same-hash' : 'exists-different-hash';
}

function addCollisionSuffix(fileName: string, collisionIndex: number): string {
  if (collisionIndex <= 0) return fileName;
  const extension = extname(fileName);
  const stem = extension ? fileName.slice(0, -extension.length) : fileName;
  return `${stem}-${collisionIndex}${extension}`;
}

function buildStoredFileName(input: Readonly<{
  sha256: string;
  category: PersistSessionMediaInput['category'];
  source: SessionMediaIngestionSource;
  suggestedName?: string;
  mimeType: SupportedSessionMediaMimeType;
  mediaKind: 'image' | 'video';
  collisionIndex?: number;
}>): string {
  const fallback = input.category === 'tool-artifact'
    ? `artifact-${input.mediaKind}`
    : `generated-${input.mediaKind}`;
  const rawName = resolveSourceSuggestedName(input.source, input.suggestedName || fallback);
  const safeName = sanitizeSessionMediaFileName(rawName, fallback);
  const nameWithExtension = withSessionMediaFileExtension(safeName, extensionForSessionMediaMimeType(input.mimeType));
  return buildSessionMediaStoredFileName(input.sha256.slice(0, 12), addCollisionSuffix(nameWithExtension, input.collisionIndex ?? 0));
}

export async function persistSessionMedia(params: Readonly<{
  workingDirectory: string;
  accessPolicy?: FilesystemAccessPolicy;
  sourceAccessPolicy?: FilesystemAccessPolicy;
  pathAllowanceRegistry: TransferPathAllowanceRegistry;
  config?: SessionMediaTransferConfig;
  maxBytes?: number;
  sessionBudgetMaxBytes?: number | null;
  workspaceBudgetMaxBytes?: number | null;
  sessionRpcTransferMaxBytes?: number | null;
  providerFileDownloader?: (source: Extract<SessionMediaIngestionSource, { kind: 'provider-file' }>) => Promise<SessionMediaProviderFileDownloadResult>;
  /**
   * Awaited before the first filesystem effect on each resolved candidate
   * destination. Operation-owned cleanup custody is durably admitted from
   * this callback before creation, so a process death after the destination
   * write but before post-write bookkeeping still leaves the file enumerable
   * for Discard/cleanup; a candidate that was never created garbage-collects
   * as a no-op.
   */
  onIntendedWorkspacePath?: (candidateWorkspaceRelativePath: string) => void | Promise<void>;
  /** Optional batch-scoped tracker to avoid re-walking workspace media dirs per item in a multi-media batch. */
  budgetTracker?: SessionMediaBudgetTracker;
  input: PersistSessionMediaInput;
}>): Promise<PersistSessionMediaResult> {
  const messageLocalId = normalizeSessionMediaPathId(params.input.messageLocalId);
  if (!messageLocalId) {
    return failure('invalid_message_local_id', 'Invalid messageLocalId');
  }
  const sessionId = normalizeSessionMediaPathId(params.input.sessionId);
  if (!sessionId) {
    return failure('invalid_session_id', 'Invalid sessionId');
  }

  const config = params.config ?? DEFAULT_SESSION_MEDIA_TRANSFER_CONFIG;
  const transferCategory = persistedSessionMediaCategoryToTransferCategory(params.input.category);
  const tempUploadRoot = join(tmpdir(), 'happier', 'uploads', randomUUID());
  const resolvedTarget = resolveConfiguredSessionMediaTransferTarget({
    config,
    tempUploadRoot,
    workingDirectory: params.workingDirectory,
    accessPolicy: params.accessPolicy,
    category: transferCategory,
  });
  if (!resolvedTarget.success) {
    const code = resolvedTarget.error.startsWith('Access denied')
      ? 'unauthorized_media_path'
      : 'invalid_media_target';
    return failure(code, resolvedTarget.error);
  }

  const maxBytes = params.maxBytes ?? configuration.filesUploadMaxFileBytes;
  const prepared = await prepareSource({
    source: params.input.source,
    workingDirectory: params.workingDirectory,
    accessPolicy: params.sourceAccessPolicy ?? params.accessPolicy,
    maxBytes,
    suggestedName: params.input.suggestedName,
    providerFileDownloader: params.providerFileDownloader,
  });
  if (isFailure(prepared)) {
    return prepared;
  }

  const sha256 = createHash('sha256').update(prepared.bytes).digest('hex');
  const sizeBytes = prepared.bytes.byteLength;
  const mediaKind = sessionMediaKindForMimeType(prepared.mimeType);

  let storedFileName: string | null = null;
  let mediaPath: string | null = null;
  let created = false;
  const maxCollisionAttempts = 100;

  for (let collisionIndex = 0; collisionIndex < maxCollisionAttempts; collisionIndex += 1) {
    const candidateFileName = buildStoredFileName({
      sha256,
      category: params.input.category,
      source: params.input.source,
      suggestedName: prepared.suggestedName,
      mimeType: prepared.mimeType,
      mediaKind,
      collisionIndex,
    });
    const candidateMediaPath = buildSessionMediaFilePath({
      categoryDirectory: resolvedTarget.uploadBasePath,
      sessionId,
      messageLocalId,
      relativeFilePath: candidateFileName,
    });
    const uploadTarget = resolveWorkspaceFileUploadTarget({
      workingDirectory: params.workingDirectory,
      accessPolicy: params.accessPolicy,
      path: candidateMediaPath,
      sizeBytes,
      overwrite: false,
      additionalAllowedWriteDirs: resolvedTarget.target.additionalAllowedWriteDirs,
      sessionRpcTransferMaxBytes: params.sessionRpcTransferMaxBytes ?? null,
    });
    if (!uploadTarget.success) {
      return failure('unauthorized_media_path', uploadTarget.error);
    }

    await params.onIntendedWorkspacePath?.(candidateMediaPath);

    const existingStat = await currentWorkspaceSource().stat(uploadTarget.target.destPath).catch(() => null);
    if (existingStat) {
      if (existingStat.isFile() && existingStat.size === sizeBytes) {
        const existingSha256 = await hashFile(uploadTarget.target.destPath).catch(() => null);
        if (existingSha256 === sha256) {
          storedFileName = candidateFileName;
          mediaPath = candidateMediaPath;
          created = false;
          break;
        }
      }
      continue;
    }

    const budgetInput = {
      workingDirectory: params.workingDirectory,
      config,
      sessionId,
      additionalBytes: sizeBytes,
      sessionBudgetMaxBytes: params.sessionBudgetMaxBytes ?? configuration.sessionMediaMaxBytesPerSession,
      workspaceBudgetMaxBytes: params.workspaceBudgetMaxBytes ?? configuration.sessionMediaMaxBytesPerWorkspace,
    };
    const budgetFailure = params.budgetTracker
      ? await params.budgetTracker.check(budgetInput)
      : await checkSessionMediaBudgets(budgetInput);
    if (budgetFailure) {
      return failure(budgetFailure.code, budgetFailure.error);
    }

    const writeResult = await writePreparedSourceAtomically({
      source: prepared,
      destinationPath: uploadTarget.target.destPath,
      expectedSha256: sha256,
    });
    if (writeResult === 'exists-different-hash') continue;

    storedFileName = candidateFileName;
    mediaPath = candidateMediaPath;
    created = writeResult === 'written';
    if (created) {
      params.budgetTracker?.recordCreatedBytes({
        workingDirectory: params.workingDirectory,
        config,
        sessionId,
        bytes: sizeBytes,
      });
    }
    break;
  }

  if (!storedFileName || !mediaPath) {
    return failure('media_path_collision', 'Unable to allocate a collision-free session media path');
  }

  const dimensions = isSessionMediaImageMimeType(prepared.mimeType)
    ? await readSessionMediaImageDimensions(prepared.bytes)
    : null;

  if (!params.budgetTracker?.hasEnsuredIgnoreRule(params.workingDirectory, config)) {
    try {
      await ensureSessionMediaIgnoreRule({
        workingDirectory: params.workingDirectory,
        config,
      });
      params.budgetTracker?.markIgnoreRuleEnsured(params.workingDirectory, config);
    } catch {
      // Ignore-rule writes are best effort and must not prevent media persistence.
    }
  }

  params.pathAllowanceRegistry.setAdditionalAllowedReadDirs(resolvedTarget.target.additionalAllowedReadDirs);
  params.pathAllowanceRegistry.setAdditionalAllowedWriteDirs(resolvedTarget.target.additionalAllowedWriteDirs);

  return {
    success: true,
    created,
    item: {
      id: sha256.slice(0, 16),
      role: params.input.role,
      category: params.input.category,
      mediaKind,
      mimeType: prepared.mimeType,
      name: storedFileName.slice(13),
      path: mediaPath,
      sizeBytes,
      sha256,
      ...(dimensions ? { width: dimensions.width, height: dimensions.height } : {}),
      ...(typeof params.input.createdAtMs === 'number' ? { createdAtMs: params.input.createdAtMs } : {}),
      origin: sanitizeOrigin(params.input.origin),
    },
  };
}
