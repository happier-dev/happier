import { createHash } from 'node:crypto';
import { constants as bufferConstants } from 'node:buffer';
import { constants as fsConstants } from 'node:fs';
import { open, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { normalizeSessionAttachmentUploadPath, readAttachmentEnvelopeUploads } from '@happier-dev/protocol';
import { filesystemPathComparisonKey } from '@/rpc/handlers/fileSystem/accessPolicy/filesystemAccessPolicy';
import { isWithinResolvedRoot } from '@/rpc/handlers/fileSystem/accessPolicy/filesystemPathAuthorization';
import { resolveSessionMediaTempUploadBasePath } from '@/transfers/sessionMedia/resolveSessionMediaTransferTarget';
import { normalizeSessionMediaWorkspaceRelativeDir } from '@/transfers/sessionMedia/sessionMediaConfig';
import { sanitizeSessionMediaFileName } from '@/transfers/sessionMedia/sanitizeSessionMediaFileName';
import { configuration } from '@/configuration';

const UPLOAD_VERIFICATION_CHUNK_BYTES = 64 * 1024;

export const SESSION_ATTACHMENT_FILE_EXCEEDS_UPLOAD_LIMIT = 'SESSION_ATTACHMENT_FILE_EXCEEDS_UPLOAD_LIMIT';

export class SessionAttachmentFileExceedsUploadLimitError extends Error {
  readonly code = SESSION_ATTACHMENT_FILE_EXCEEDS_UPLOAD_LIMIT;

  constructor(readonly maxBytes: number) {
    super(`Session attachment exceeds the configured ${maxBytes}-byte file upload limit`);
    this.name = 'SessionAttachmentFileExceedsUploadLimitError';
  }
}

function readConfiguredWorkspaceUploadPath(upload: ReturnType<typeof readAttachmentEnvelopeUploads>[number]): string | null {
  // Workspace upload storage can use a custom relative root. Confirm the
  // transfer owner's filename and /messages/<message-id>/ layout.
  if (upload.path.includes('\0') || /^[a-z][a-z0-9+.-]*:\/\//i.test(upload.path)) return null;
  const relative = normalizeSessionMediaWorkspaceRelativeDir(upload.path);
  if (!relative || !upload.name || path.posix.basename(path.posix.dirname(path.posix.dirname(relative))) !== 'messages') return null;
  const filename = path.posix.basename(relative);
  return /^[a-f0-9]{8}-/.test(filename) && filename.slice(9) === sanitizeSessionMediaFileName(upload.name)
    ? relative
    : null;
}

async function resolveUploadReadPath(cwd: string, uploadPath: string): Promise<string | null> {
  const absolutePath = path.resolve(cwd, uploadPath);
  const temporary = path.isAbsolute(uploadPath);
  const platform = process.platform;
  if (temporary && !isWithinResolvedRoot(filesystemPathComparisonKey(absolutePath),
    filesystemPathComparisonKey(resolveSessionMediaTempUploadBasePath()), platform)) return null;

  try {
    const [realUploadPath, realBase] = await Promise.all([realpath(absolutePath), realpath(temporary ? tmpdir() : cwd)]);
    const root = temporary
      ? resolveSessionMediaTempUploadBasePath(realBase)
      : path.resolve(realBase, path.dirname(path.dirname(uploadPath)));
    return isWithinResolvedRoot(filesystemPathComparisonKey(realUploadPath), filesystemPathComparisonKey(root), platform)
      ? realUploadPath
      : null;
  } catch {
    return null;
  }
}

async function readMatchingDeclaredUpload(params: Readonly<{
  absolutePath: string;
  sha256: string;
  sizeBytes: number | null;
  maxBytes: number;
  retainBytes: boolean;
}>): Promise<Buffer | true | null> {
  let file: Awaited<ReturnType<typeof open>> | null = null;
  try {
    // On platforms that support these flags, opening a FIFO cannot block
    // verification, and a replaced final symlink is not followed.
    const flags = fsConstants.O_RDONLY | (fsConstants.O_NONBLOCK ?? 0) | (fsConstants.O_NOFOLLOW ?? 0);
    file = await open(params.absolutePath, flags);
    const fileStat = await file.stat();
    if (!fileStat.isFile()) return null;
    if (params.sizeBytes !== null && fileStat.size !== params.sizeBytes) return null;
    if (fileStat.size > params.maxBytes) {
      throw new SessionAttachmentFileExceedsUploadLimitError(params.maxBytes);
    }

    // Read from the same handle and look one byte past the stat size to detect
    // growth. Path-only verification hashes chunks without retaining file contents.
    const readLimit = fileStat.size + 1;
    const buffer = Buffer.alloc(params.retainBytes ? readLimit : Math.min(readLimit, UPLOAD_VERIFICATION_CHUNK_BYTES));
    const hash = createHash('sha256');
    let bytesReadTotal = 0;
    while (bytesReadTotal < readLimit) {
      const offset = params.retainBytes ? bytesReadTotal : 0;
      const { bytesRead } = await file.read(
        buffer,
        offset,
        Math.min(buffer.byteLength - offset, readLimit - bytesReadTotal),
        bytesReadTotal,
      );
      if (bytesRead === 0) break;
      hash.update(buffer.subarray(offset, offset + bytesRead));
      bytesReadTotal += bytesRead;
    }
    if (bytesReadTotal > params.maxBytes) {
      throw new SessionAttachmentFileExceedsUploadLimitError(params.maxBytes);
    }
    if (bytesReadTotal !== fileStat.size || hash.digest('hex') !== params.sha256) return null;
    return params.retainBytes ? buffer.subarray(0, bytesReadTotal) : true;
  } catch (error) {
    if (error instanceof SessionAttachmentFileExceedsUploadLimitError) throw error;
    return null;
  } finally {
    await file?.close().catch(() => undefined);
  }
}

async function* readTrustedSessionAttachmentUploads(params: Readonly<{
  cwd: string;
  metadata: unknown;
  includeOrdinaryFiles: boolean;
  maxBytes?: number;
}>) {
  const maxBytes = params.includeOrdinaryFiles
    ? configuration.filesUploadMaxFileBytes
    : Math.min(params.maxBytes ?? configuration.filesImageReadMaxBytes, bufferConstants.MAX_LENGTH - 1);

  for (const upload of readAttachmentEnvelopeUploads(params.metadata)) {
    if (!upload.sha256 || (!params.includeOrdinaryFiles && !upload.isImage)) continue;
    const standardPath = normalizeSessionAttachmentUploadPath(upload.path);
    const isStandardUpload = standardPath
      && (path.isAbsolute(standardPath) || standardPath.startsWith('.happier/uploads/messages/'));
    const uploadPath = isStandardUpload ? standardPath
      : params.includeOrdinaryFiles ? readConfiguredWorkspaceUploadPath(upload) : null;
    if (!uploadPath) continue;
    const readPath = await resolveUploadReadPath(params.cwd, uploadPath);
    if (!readPath) continue;
    let bytes: Buffer | true | null;
    try {
      bytes = await readMatchingDeclaredUpload({
        absolutePath: readPath,
        sha256: upload.sha256,
        sizeBytes: upload.sizeBytes,
        maxBytes,
        retainBytes: !params.includeOrdinaryFiles,
      });
    } catch (error) {
      // The Claude prompt can still deliver the user's message and other uploads
      // if a retained upload no longer fits the local read budget.
      if (params.includeOrdinaryFiles && error instanceof SessionAttachmentFileExceedsUploadLimitError) continue;
      throw error;
    }
    if (bytes) yield { uploadPath, absolutePath: readPath, bytes };
  }
}

export async function readTrustedSessionAttachmentLocalImages(params: Readonly<{
  cwd: string;
  metadata: unknown;
  maxBytes?: number;
}>): Promise<ReadonlyMap<string, Buffer>> {
  const trusted = new Map<string, Buffer>();
  for await (const upload of readTrustedSessionAttachmentUploads({ ...params, includeOrdinaryFiles: false })) {
    if (Buffer.isBuffer(upload.bytes)) trusted.set(upload.uploadPath, upload.bytes);
  }
  return trusted;
}

export async function resolveTrustedSessionAttachmentFilePaths(params: Readonly<{
  cwd: string;
  metadata: unknown;
}>): Promise<ReadonlySet<string>> {
  const paths = new Set<string>();
  for await (const upload of readTrustedSessionAttachmentUploads({ ...params, includeOrdinaryFiles: true })) {
    paths.add(upload.absolutePath);
  }
  return paths;
}

export async function resolveTrustedSessionAttachmentLocalImagePaths(params: Readonly<{
  cwd: string;
  metadata: unknown;
}>): Promise<ReadonlySet<string>> {
  return new Set((await readTrustedSessionAttachmentLocalImages(params)).keys());
}
