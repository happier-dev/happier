import { bindToHostedSessionScope, sessionProcessEnvironment } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { randomUUID } from 'node:crypto';
import { dirname, posix, resolve } from 'node:path';

import { RequestError, type InitializeRequest, type ReadTextFileRequest, type WriteTextFileRequest } from '@agentclientprotocol/sdk/unstable';

import { authorizeFilesystemPath, resolveFilesystemTargetPath } from '@/rpc/handlers/fileSystem/accessPolicy/filesystemPathAuthorization';
import { FilesystemAccessPolicyConfigurationError, resolveFilesystemAccessPolicy } from '@/rpc/handlers/fileSystem/accessPolicy/filesystemAccessPolicy';
import { isCanonicalAbsolutePathInsideRoot } from '@/utils/path/expandHomeDirPath';
import { currentWorkspaceSource } from '@/workspaces/source/workspaceSource';

import type { AcpPermissionHandler } from '../permissions/acpPermissionHandler';
import type { AcpClientConnectionHandlers } from '../connection/types';
import { buildAcpModelPickerMetadata } from '../connection/acpModelPickerMetadata';

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function isTruthyEnv(value: string | undefined): boolean {
  const normalized = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return normalized === '1' || normalized === 'true' || normalized === 'yes' || normalized === 'on';
}

export function isAcpFsEnabled(): boolean {
  // Default ON: ACP agents that support the `fs` capability will route file reads/writes
  // through the client (Happier), so host-mediated operations can apply workspace policy.
  // This does not sandbox an Agent process that can access the filesystem directly.
  const raw = sessionProcessEnvironment().HAPPIER_ACP_FS;
  if (raw === undefined) return true;
  return isTruthyEnv(raw);
}

export function buildInitializeRequest(params: {
  clientName: string;
  clientVersion: string;
  fsEnabled?: boolean;
  terminalEnabled?: boolean;
  elicitationEnabled?: boolean;
  parameterizedModelPicker?: boolean;
  nativeChildCapabilities?: Readonly<Record<string, true>>;
}): InitializeRequest {
  const fsEnabled = params.fsEnabled ?? isAcpFsEnabled();
  const pickerMetadata = buildAcpModelPickerMetadata(params.parameterizedModelPicker);
  return {
    protocolVersion: 1,
    clientCapabilities: {
      fs: {
        readTextFile: fsEnabled,
        writeTextFile: fsEnabled,
      },
      ...(params.terminalEnabled ? { terminal: true } : {}),
      ...(params.elicitationEnabled ? { elicitation: { form: {} } } : {}),
      ...(params.nativeChildCapabilities || pickerMetadata
        ? { _meta: { ...params.nativeChildCapabilities, ...pickerMetadata } }
        : {}),
    },
    clientInfo: {
      name: params.clientName,
      version: params.clientVersion,
    },
  };
}

/**
 * ACP has no permission-denied code; implementation-specific codes must sit outside the
 * JSON-RPC/ACP reserved ranges, so a denied write uses this one with a readable message.
 */
const ACP_FS_WRITE_DENIED_ERROR_CODE = 403;

function machineAllowsOsUserReads(): boolean {
  try {
    return resolveFilesystemAccessPolicy({ env: sessionProcessEnvironment() }).kind === 'osUser';
  } catch (error) {
    if (error instanceof FilesystemAccessPolicyConfigurationError) return false;
    throw error;
  }
}

function toAcpFsError(error: unknown, path: string): unknown {
  if (error instanceof RequestError) return error;
  const errno = (error as NodeJS.ErrnoException | undefined)?.code;
  if (errno === 'ENOENT') return RequestError.resourceNotFound(path);
  const message = error instanceof Error ? error.message : String(error);
  return RequestError.internalError({ path, ...(errno ? { errno } : {}) }, message);
}

/**
 * Serve ACP filesystem calls through the admitted Session source, including when a
 * transport invokes a handler outside the registering scope. The Session permission
 * owner still decides writes. Failures carry the path and cause in the JSON-RPC message.
 */
export function createAcpClientFsMethods(params: {
  cwd: string;
  permissionHandler?: AcpPermissionHandler;
  beforeRequest?: (sessionId: string, considerOsUserRead?: boolean) => Promise<void | Readonly<{
    assertCurrent(): void;
    requireExplicitApproval?: true;
    assertOsUserRead?(): void;
  }>>;
}): Required<Pick<AcpClientConnectionHandlers, 'readTextFile' | 'writeTextFile'>> {
  const source = currentWorkspaceSource();
  const target = source.kind === 'target';
  const considerOsUserRead = !target && params.beforeRequest !== undefined && machineAllowsOsUserReads();
  const parentDirectory = target ? posix.dirname : dirname;
  const rootResolved = target ? source.rootPath ?? params.cwd : resolve(params.cwd);
  const rootRealPromise = target ? Promise.resolve(rootResolved) : source.realpath(rootResolved).catch(() => rootResolved);

  const isWithinAnyRoot = (roots: string[], target: string): boolean => {
    for (const root of roots) {
      if (isCanonicalAbsolutePathInsideRoot(root, target)) return true;
    }
    return false;
  };

  const resolveRequestPath = async (
    targetPath: string,
    opts: { kind: 'read'; allowOutsideProject?: boolean } | { kind: 'write' },
  ): Promise<{ path: string; outsideProject?: true }> => {
    if (target) {
      const resolved = resolveFilesystemTargetPath({ targetPath, defaultDirectory: rootResolved, platform: 'linux' });
      if (!resolved.valid) throw RequestError.invalidParams({ path: targetPath }, resolved.error);
      return { path: resolved.resolvedPath };
    }
    const authorization = authorizeFilesystemPath({
      targetPath,
      defaultDirectory: rootResolved,
      accessPolicy: { kind: 'restrictedRoots', roots: [rootResolved] },
    });
    const traversalDenied = () => new Error(`Permission denied for ${opts.kind}TextFile (path traversal)`);
    const allowOutsideProject = opts.kind === 'read' && opts.allowOutsideProject;
    const resolved = authorization.valid || !allowOutsideProject ? authorization
      : resolveFilesystemTargetPath({ targetPath, defaultDirectory: rootResolved });
    if (!resolved.valid) throw traversalDenied();
    const targetResolved = resolved.resolvedPath;

    const rootReal = await rootRealPromise;
    // `realpath()` can normalize the same directory into different spellings on some platforms
    // (for example: Windows mapped drive letters vs UNC paths). Treat both spellings as valid roots.
    const roots = rootReal === rootResolved ? [rootResolved] : [rootResolved, rootReal];
    const resolveExistingAncestorRealPath = async (startPath: string): Promise<string> => {
      let candidate = startPath;
      while (true) {
        const candidateReal = await source.realpath(candidate).catch((error) => {
          const errno = (error as NodeJS.ErrnoException | undefined)?.code;
          if (errno === 'ENOENT') return null;
          throw new Error(`Permission denied for ${opts.kind}TextFile (cannot resolve path)`);
        });
        if (candidateReal) return candidateReal;
        const parent = dirname(candidate);
        if (parent === candidate) {
          throw new Error(`Permission denied for ${opts.kind}TextFile (cannot resolve path)`);
        }
        candidate = parent;
      }
    };

    if (opts.kind === 'read') {
      const targetReal = await source.realpath(targetResolved).catch((error) => {
        const errno = (error as NodeJS.ErrnoException | undefined)?.code;
        if (errno === 'ENOENT') return null;
        throw new Error(`Permission denied for ${opts.kind}TextFile (cannot resolve path)`);
      });
      const targetOrAncestorReal = targetReal
        ?? await resolveExistingAncestorRealPath(dirname(targetResolved));
      if (!isWithinAnyRoot(roots, targetOrAncestorReal)) {
        if (allowOutsideProject) return { path: targetResolved, outsideProject: true };
        throw traversalDenied();
      }
      if (!authorization.valid) throw traversalDenied();
      return { path: targetResolved };
    }

    const targetReal = await source.realpath(targetResolved).catch((error) => {
      const errno = (error as NodeJS.ErrnoException | undefined)?.code;
      if (errno === 'ENOENT') return null;
      throw new Error(`Permission denied for ${opts.kind}TextFile (cannot resolve path)`);
    });
    if (targetReal && !isWithinAnyRoot(roots, targetReal)) {
      throw new Error(`Permission denied for ${opts.kind}TextFile (path traversal)`);
    }

    const existingAncestorReal = await resolveExistingAncestorRealPath(dirname(targetResolved));
    if (!isWithinAnyRoot(roots, existingAncestorReal)) {
      throw new Error(`Permission denied for ${opts.kind}TextFile (path traversal)`);
    }
    return { path: targetResolved };
  };

  const readTextFile = bindToHostedSessionScope(async (req: ReadTextFileRequest) => {
    const owner = await params.beforeRequest?.(req.sessionId, considerOsUserRead);
    const { path: targetPath, outsideProject } = await resolveRequestPath(req.path, {
      kind: 'read',
      allowOutsideProject: owner?.assertOsUserRead !== undefined,
    });
    const assertReadAuthority = () => {
      owner?.assertCurrent();
      if (outsideProject) owner?.assertOsUserRead?.();
    };
    assertReadAuthority();
    const bytes = await source.readFile(targetPath).catch((error: unknown) => {
      throw target ? toAcpFsError(error, targetPath) : error;
    });
    assertReadAuthority();
    const full = bytes.toString('utf8');
    const line = typeof req.line === 'number' ? req.line : null;
    const limit = typeof req.limit === 'number' ? req.limit : null;

    if (line === null && limit === null) {
      return { content: full };
    }

    const lines = full.split('\n');
    const startIdx = Math.max(0, (line ?? 1) - 1);
    const endIdx = limit === null ? lines.length : startIdx + Math.max(0, limit);
    const slice = lines.slice(startIdx, endIdx);
    // Preserve behavior similar to "read lines": remove trailing empty line if caused by final newline.
    if (slice.length > 0 && slice[slice.length - 1] === '') slice.pop();
    return { content: slice.join('\n') };
  });

  const writeTextFile = bindToHostedSessionScope(async (req: WriteTextFileRequest) => {
    const owner = await params.beforeRequest?.(req.sessionId);
    const { path: targetPath } = await resolveRequestPath(req.path, { kind: 'write' });
    owner?.assertCurrent();
    const reqRecord = asRecord(req) ?? {};
    const meta = asRecord(reqRecord._meta) ?? {};
    const toolCallId = typeof meta.toolCallId === 'string' ? meta.toolCallId : `acp-fs-write:${randomUUID()}`;
    const permissionInput = {
      path: targetPath,
      bytes: Buffer.byteLength(req.content, 'utf8'),
    };
    const permissionContext = {
      origin: 'host_acp_fs_write' as const,
      ...(owner?.requireExplicitApproval ? { requireExplicitApproval: true as const } : {}),
    };
    const isApproved = (decision: string): boolean => (
      decision === 'approved'
      || (!owner?.requireExplicitApproval && (decision === 'approved_for_session' || decision === 'approved_execpolicy_amendment'))
    );
    const denied = (reasonCode = 'permission_denied'): RequestError => new RequestError(
      ACP_FS_WRITE_DENIED_ERROR_CODE,
      `Permission denied for writeTextFile: ${reasonCode}`,
      { path: targetPath, toolCallId, reasonCode },
    );
    const rethrowAsAcpFsError = (error: unknown): never => {
      throw target ? toAcpFsError(error, targetPath) : error;
    };

    if ((target || owner?.requireExplicitApproval) && !params.permissionHandler) throw denied();
    let expectation: string | null | undefined;
    if (target) {
      if (!source.hashFile) throw RequestError.internalError({ path: targetPath, errno: 'workspace_source_operation_unavailable' });
      expectation = await source.hashFile(targetPath).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return null;
        throw toAcpFsError(error, targetPath);
      });
      owner?.assertCurrent();
    }
    if (params.permissionHandler) {
      const result = await params.permissionHandler.handleToolCall(
        toolCallId,
        'writeTextFile',
        permissionInput,
        permissionContext,
      );
      if (!isApproved(result.decision)) throw denied(result.reasonCode);
    }

    owner?.assertCurrent();
    await source.mkdir(parentDirectory(targetPath), { recursive: true }).catch(rethrowAsAcpFsError);
    owner?.assertCurrent();
    const finalDecision = params.permissionHandler?.getImmediateDecision?.(
      toolCallId,
      'writeTextFile',
      permissionInput,
      permissionContext,
    );
    if (finalDecision && !isApproved(finalDecision.decision)) throw denied(finalDecision.reasonCode);
    if (!target) await resolveRequestPath(targetPath, { kind: 'write' });
    owner?.assertCurrent();
    const bytes = Buffer.from(req.content, 'utf8');
    if (expectation !== undefined) {
      const result = await source.replaceFile({ destPath: targetPath, expectation, projectFile: true, source: { kind: 'bytes', bytes } });
      if (!result.success) throw RequestError.internalError({ path: targetPath, errno: result.errorCode }, result.error);
    } else {
      await source.writeFile(targetPath, bytes).catch(rethrowAsAcpFsError);
    }
    return {};
  });

  return { readTextFile, writeTextFile };
}
