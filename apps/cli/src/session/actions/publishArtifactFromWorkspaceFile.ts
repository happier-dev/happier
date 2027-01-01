import { realpath } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { basename, isAbsolute, join, relative, sep } from 'node:path';
import { assembleArtifactHtmlBundleV1, isArtifactHtmlBundleEntrypointV1, prepareArtifactWorkspaceFileV1 } from '@happier-dev/protocol/artifacts/artifactWorkspaceFileV1';
import { ARTIFACT_SOURCE_OUTSIDE_FOLDER_ERROR_V1 } from '@happier-dev/protocol/artifacts/artifactBinaryV1';
import type { ArtifactSavedByV1 } from '@happier-dev/protocol';
import { ARTIFACT_RETURNED_BODY_VERSION_V1, type ArtifactReturnPublicationV1, type ReturnedCheckV1 } from '@happier-dev/protocol/artifacts/artifactReturnedV1';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { UiSurfaceCapabilityRequestV1 } from '@happier-dev/protocol/plugins/contributions/ui/hostedHtmlCapabilitiesV1';
import { configuration } from '@/configuration';
import type { createAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import { createTransferSessionLifecycle } from '@happier-dev/transfers/node';
import { TransferSessionStore } from '@happier-dev/transfers/node';
import { resolveWorkspaceFileDownloadSource } from '@/transfers/targets/resolveWorkspaceFileDownloadSource';
import { resolveWorkspaceFileUploadTarget } from '@/transfers/targets/resolveWorkspaceFileUploadTarget';
import { validatePath } from '@/rpc/handlers/pathSecurity';
import { readHostedSessionScope } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { resolveSessionTargetWorkspace } from '@/daemon/sessions/sessionTargetWorkspaces';
import { localWorkspaceSource } from '@/workspaces/source/localWorkspaceSource';
import { runWithWorkspaceSourceDemand, selectWorkspaceSource, type WorkspaceSource } from '@/workspaces/source/workspaceSource';

export type ArtifactSessionWorkspaceCaller = Readonly<{
  sessionId: string; machineId: string; directory: string; runId?: string; rootPath?: never;
  requiresManagedTarget?: boolean;
  confineRunTo?: string;
  admitLocalRead?: () => Promise<void>;
}>;
export type ArtifactWorkspaceCaller = ArtifactSessionWorkspaceCaller
  | Readonly<{ rootPath: string; machineId: string; directory: string; sessionId?: never; runId?: never; admitLocalRead?: () => Promise<void> }>;

export type ResolveWorkspacePublishCaller = (
  context: import('@happier-dev/protocol').ActionExecutorContext,
  options?: Readonly<{
    reviewedWorkspaceSessionId?: string;
    hostedPreparation?: true;
    hostedEffect?: true;
    explicitWorkspace?: ArtifactWorkspaceCaller;
    write?: boolean;
  }>,
) => Promise<ArtifactWorkspaceCaller | null>;

export async function resolveConfinedArtifactRunDirectory(parent: string, directory: string, resolvePath: WorkspaceSource['realpath']) {
  const forbidden = () => Object.assign(new Error('artifact_source_forbidden'), { code: 'artifact_source_forbidden' });
  const [parentPath, runPath] = await Promise.all([resolvePath(parent), resolvePath(directory)]).catch(() => { throw forbidden(); });
  const inside = relative(parentPath, runPath);
  if (inside === '..' || inside.startsWith(`..${sep}`) || isAbsolute(inside)) throw forbidden();
  return runPath;
}

type ArtifactWorkspaceDestination = Readonly<{
  caller: ArtifactSessionWorkspaceCaller;
  path: string;
  overwrite?: boolean;
  signal?: AbortSignal;
}>;

/** Reads and writes happen where the Session's folder is: in its managed workspace, or on this computer. */
async function runInCallerWorkspace<T>(caller: ArtifactWorkspaceCaller, effect: (workspace: WorkspaceSource) => Promise<T>): Promise<T> {
  const hosted = readHostedSessionScope();
  const workspace = caller.sessionId !== undefined
    ? await selectWorkspaceSource({ sessionId: caller.sessionId }, placement =>
      (hosted?.sessionId === caller.sessionId ? hosted.workspaceSource : undefined) ?? resolveSessionTargetWorkspace(placement),
      caller.requiresManagedTarget ? async () => ({ requiresManagedTarget: true }) : undefined)
    : localWorkspaceSource;
  return await runWithWorkspaceSourceDemand(workspace, () => effect(workspace));
}

function resolveArtifactWorkspaceDestination(params: ArtifactWorkspaceDestination & Readonly<{ sizeBytes: number }>) {
  params.signal?.throwIfAborted();
  if (!params.caller.sessionId || !params.caller.machineId || !isAbsolute(params.caller.directory)) {
    throw Object.assign(new Error('artifact_source_unavailable'), { code: 'artifact_source_unavailable' });
  }
  const resolved = resolveWorkspaceFileUploadTarget({ workingDirectory: params.caller.directory,
    path: params.path, sizeBytes: params.sizeBytes, overwrite: params.overwrite ?? false,
    accessPolicy: { kind: 'restrictedRoots', roots: [params.caller.directory] } });
  if (!resolved.success) {
    throw createActionExecuteFailureError({ ok: false, errorCode: 'artifact_destination_forbidden', effectAttempted: false,
      error: "The document can't be written there. The path must be inside the Session's folder, and the file within the upload size limit." });
  }
  return resolved.target;
}

/** The same destination, looked at before the person is asked; the write itself still refuses a file that appears later. */
export async function checkArtifactWorkspaceDestination(params: ArtifactWorkspaceDestination & Readonly<{ sizeBytes: number }>) {
  await runInCallerWorkspace(params.caller, async workspace => {
    const target = resolveArtifactWorkspaceDestination(params);
    if (params.overwrite) return;
    const existing = await workspace.lstat(target.destPath).catch((error: unknown) => {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return null;
      throw error;
    });
    if (existing) throw destinationExists(params.path);
  });
}

const destinationExists = (path: string) => createActionExecuteFailureError({ ok: false, errorCode: 'EEXIST', effectAttempted: false,
  error: `${path} already exists. Choose another path, or pass overwrite: true to replace it.` });

type WriteArtifactWorkspaceFileInput = ArtifactWorkspaceDestination & Readonly<{ bytes: Uint8Array; sha256: string }>;

/** Account bytes use the incumbent confined upload target and transfer finalizer. */
export async function writeArtifactWorkspaceFile(params: WriteArtifactWorkspaceFileInput) {
  return await runInCallerWorkspace(params.caller, () => writeArtifactToWorkspace(params));
}

async function writeArtifactToWorkspace(params: WriteArtifactWorkspaceFileInput) {
  const target = resolveArtifactWorkspaceDestination({ ...params, sizeBytes: params.bytes.byteLength });
  const transfers = new TransferSessionStore({ ttlMs: configuration.filesTransferSessionTtlMs });
  const lifecycle = createTransferSessionLifecycle({ store: transfers, chunkSizeBytes: configuration.filesTransferChunkBytes });
  try {
    const session = await lifecycle.openUploadTransferSession({ target, sha256Expected: params.sha256 });
    for (let offset = 0, index = 0; offset < params.bytes.byteLength; offset += session.chunkSizeBytes, index += 1) {
      params.signal?.throwIfAborted();
      const chunk = await lifecycle.writeUploadTransferChunk({ uploadId: session.uploadId, index,
        contentBase64: Buffer.from(params.bytes.subarray(offset, offset + session.chunkSizeBytes)).toString('base64') });
      if (!chunk.success) throw Object.assign(new Error('artifact_destination_transfer_failed'), { code: 'artifact_destination_transfer_failed' });
    }
    params.signal?.throwIfAborted();
    const result = await lifecycle.finalizeUploadTransferSession({ uploadId: session.uploadId });
    if (!result.success) {
      const code = result.errorCode ?? 'artifact_destination_transfer_failed';
      if (code === 'EEXIST') throw destinationExists(params.path);
      throw Object.assign(new Error(code), { code });
    }
    return { path: relative(params.caller.directory, target.destPath).split(sep).join('/'), sizeBytes: params.bytes.byteLength };
  } finally { await transfers.dispose(); }
}

type ReadArtifactWorkspaceFileInput = Readonly<{
  caller: ArtifactWorkspaceCaller;
  path: string;
  entrypoint?: string;
  /** Opens a folder at this page when the caller names only the folder. */
  folderEntrypoint?: string;
  mime?: string;
  kind?: string;
  title?: string;
  requestedCapabilities?: UiSurfaceCapabilityRequestV1;
  expectedSha256?: string;
  signal?: AbortSignal;
}>;

/** Every Artifact file input uses the same confined workspace transfer owner and its byte budget. */
export async function readArtifactWorkspaceFile(params: ReadArtifactWorkspaceFileInput, admittedSource?: WorkspaceSource) {
  params.signal?.throwIfAborted();
  if ((!params.caller.sessionId && !params.caller.rootPath) || !params.caller.machineId || !isAbsolute(params.caller.directory)) {
    throw Object.assign(new Error('artifact_source_unavailable'), { code: 'artifact_source_unavailable' });
  }
  return admittedSource
    ? await readArtifactFromSource(params, admittedSource)
    : await runInCallerWorkspace(params.caller, workspace => readArtifactFromSource(params, workspace));
}

async function readArtifactFromSource(params: ReadArtifactWorkspaceFileInput, workspace: WorkspaceSource) {
  const forbidden = () => Object.assign(new Error('artifact_source_forbidden'), { code: 'artifact_source_forbidden' });
  const outsideFolder = () => createActionExecuteFailureError({ ok: false, errorCode: 'artifact_source_forbidden',
    error: ARTIFACT_SOURCE_OUTSIDE_FOLDER_ERROR_V1 });
  if (params.path.split(/[\\/]/u).includes('..')) throw outsideFolder();
  if (workspace.kind === 'local' || (params.caller.sessionId && params.caller.confineRunTo)) await params.caller.admitLocalRead?.();
  const directory = params.caller.sessionId && params.caller.confineRunTo
    ? await resolveConfinedArtifactRunDirectory(params.caller.confineRunTo, params.caller.directory, realpath)
    : params.caller.directory;
  const authorized = validatePath(params.path, directory, [],
    { kind: 'restrictedRoots', roots: [directory] });
  if (!authorized.valid || !authorized.resolvedPath) throw outsideFolder();
  const sourcePath = authorized.resolvedPath;
  const sourceRelativePath = relative(directory, sourcePath);
  // Realpath containment alone allows in-root symlinks. Publication refuses every link
  // component within the proven root rather than copying a link's mutable destination.
  let componentPath = directory;
  let sourceStats = await workspace.lstat(componentPath);
  if (sourceStats.isSymbolicLink()) throw outsideFolder();
  for (const component of sourceRelativePath.split(sep).filter(Boolean)) {
    componentPath = join(componentPath, component);
    params.signal?.throwIfAborted();
    sourceStats = await workspace.lstat(componentPath);
    if (sourceStats.isSymbolicLink()) throw outsideFolder();
  }
  if (sourceStats.isSymbolicLink() || (!sourceStats.isFile() && !sourceStats.isDirectory())) throw forbidden();
  const entrypoint = params.entrypoint ?? (sourceStats.isDirectory() ? params.folderEntrypoint : undefined);
  if (sourceStats.isDirectory()) {
    if (entrypoint === undefined || !isArtifactHtmlBundleEntrypointV1(entrypoint)) throw forbidden();
    try {
      if (!(await workspace.lstat(join(sourcePath, ...entrypoint.split('/')))).isFile()) throw forbidden();
    } catch {
      params.signal?.throwIfAborted();
      throw forbidden();
    }
  }
  params.signal?.throwIfAborted();
  const transfers = new TransferSessionStore({ ttlMs: configuration.filesTransferSessionTtlMs });
  const lifecycle = createTransferSessionLifecycle({ store: transfers, chunkSizeBytes: configuration.filesTransferChunkBytes });
  try {
    const readFile = async (path: string) => {
      params.signal?.throwIfAborted();
      const resolved = await resolveWorkspaceFileDownloadSource({ workingDirectory: directory,
        path, asZip: false, confinedToWorkingDirectory: true });
      if (!resolved.success) {
        if (resolved.errorCode === 'not_found') throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
        if (resolved.errorCode === 'download_too_large') {
          throw createActionExecuteFailureError({ ok: false, errorCode: resolved.errorCode, effectAttempted: false,
            error: `The file is larger than the ${configuration.filesDownloadMaxFileBytes} bytes that can be kept.` });
        }
        throw forbidden();
      }
      const session = await lifecycle.openDownloadTransferSession({ source: resolved.source });
      const chunks: Buffer[] = [];
      let index = 0;
      for (;;) {
        params.signal?.throwIfAborted();
        const chunk = await lifecycle.readDownloadTransferChunk({ downloadId: session.downloadId, index });
        if (!chunk.success || !('contentBase64' in chunk)) {
          throw Object.assign(new Error('artifact_source_transfer_failed'), { code: 'artifact_source_transfer_failed' });
        }
        chunks.push(Buffer.from(chunk.contentBase64, 'base64'));
        if (chunk.isLast) break;
        index += 1;
      }
      await lifecycle.finalizeDownloadTransferSession({ downloadId: session.downloadId });
      params.signal?.throwIfAborted();
      return Buffer.concat(chunks);
    };
    const metadata = { name: basename(sourcePath), path: sourceRelativePath.split(sep).join('/') || '.' };
    if (sourceStats.isFile()) {
      if (entrypoint !== undefined) throw forbidden();
      const bytes = await readFile(sourcePath);
      const file = { ...metadata, bytes, sha: createHash('sha256').update(bytes).digest('hex') };
      const prepared = prepareArtifactWorkspaceFileV1({ caller: params.caller, file, input: params });
      return { ...file, bundle: prepared.bundle, content: prepared };
    }
    const visit = async (directory: string): Promise<Array<Readonly<{ key: string; bytes: Uint8Array }>>> => {
      params.signal?.throwIfAborted();
      const entries = (await workspace.readdir(directory)).map(entry => entry.name).sort();
      const paths = entries.map(entry => join(directory, entry));
      const statList = await Promise.all(paths.map(path => workspace.lstat(path)));
      params.signal?.throwIfAborted();
      for (const stats of statList) {
        if (stats.isSymbolicLink() || (!stats.isDirectory() && !stats.isFile())) throw outsideFolder();
      }
      const nested = await Promise.all(paths.map(async (path, index) => {
        const stats = statList[index]!;
        if (stats.isDirectory()) return await visit(path);
        return [{ key: relative(sourcePath, path).split(sep).join('/'), bytes: await readFile(path) }];
      }));
      return nested.flat();
    };
    const files = await visit(sourcePath);
    params.signal?.throwIfAborted();
    const bundle = assembleArtifactHtmlBundleV1({ entrypoint: entrypoint!, files });
    const bytes = Buffer.from(JSON.stringify(bundle), 'utf8');
    const file = { ...metadata, bytes, sha: createHash('sha256').update(bytes).digest('hex'), bundle };
    return { ...file, content: prepareArtifactWorkspaceFileV1({ caller: params.caller, file, input: params }) };
  } finally {
    await transfers.dispose();
  }
}

export async function publishArtifactFromWorkspaceFile(params: Readonly<{
  store: ReturnType<typeof createAccountArtifactStore>;
  caller: ArtifactWorkspaceCaller;
  input: Readonly<{ path: string; entrypoint?: string; title?: string; mime?: string; kind?: string;
    checks?: readonly ReturnedCheckV1[]; requestedCapabilities?: UiSurfaceCapabilityRequestV1; expectedSha256?: string }>;
  savedBy?: ArtifactSavedByV1;
  returnPublication?: ArtifactReturnPublicationV1;
  signal?: AbortSignal;
}>) {
  const { returnPublication, store } = params;
  const options = { savedBy: params.savedBy, checks: params.input.checks, ...(params.signal ? { signal: params.signal } : {}) };
  // The same output of the same report is one entry, even if its file changed, was renamed or is gone. Home could test
  // guesses against the id of a sealed entry, so the file's name isn't part of it.
  let artifactId: string | undefined;
  if (returnPublication) {
    const { returned: { by }, eventId, outputIndex } = returnPublication;
    const source = JSON.stringify(['returned', by.kind, by.id, eventId, outputIndex]);
    const existing = await store.lookupReturnedFile(source, ARTIFACT_RETURNED_BODY_VERSION_V1, params.signal);
    artifactId = existing.artifactId;
    if (existing.kept) return { artifactId, revision: { headerVersion: 1, bodyVersion: ARTIFACT_RETURNED_BODY_VERSION_V1 },
      ...(existing.mime ? { mime: existing.mime } : {}) };
  }
  const file = await readArtifactWorkspaceFile({ caller: params.caller, ...params.input,
    ...(returnPublication ? { folderEntrypoint: 'index.html' } : {}), signal: params.signal });
  const { bundle: _bundle, ...content } = file.content;
  params.signal?.throwIfAborted();
  if (!returnPublication) return await store.create({ ...content, ...options });
  const { returned, projectKey } = returnPublication;
  const created = await store.create({ ...content, ...options, artifactId,
    returned, ...(projectKey ? { filing: { projectKey } } : {}) });
  return { ...created, mime: content.header.mime };
}
