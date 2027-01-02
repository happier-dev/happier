import { NativeSessionDirectoryCommandSchema, executeNativeSessionDirectoryPreparation } from './sessionDirectoryEffect';
import { createHash, randomUUID } from 'node:crypto';
import { copyFile, rename, rm } from 'node:fs/promises';
import { z } from 'zod/mini';
import { TransferSessionStore } from '@happier-dev/transfers/node';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { SessionAttachmentHandleV1Schema } from '@happier-dev/protocol/transfers/sessions/sessionAttachmentHandleV1';
import { configuration as cliConfiguration } from '@/configuration';
import type { RpcHandler, RpcHandlerRegistrar } from '@/api/rpc/types';
import type { CapabilitiesDetectRequest, CapabilitiesDetectResponse,
  CapabilitiesInvokeRequest, CapabilitiesInvokeResponse } from '@/capabilities/types';
import { registerTransferDownloadRpcHandlers } from '@/transfers/rpc/registerTransferDownloadRpcHandlers';
import { registerTransferUploadRpcHandlers } from '@/transfers/rpc/registerTransferUploadRpcHandlers';
import { resolveServerRoutedTransferMaxBytes } from '@/transfers/policy/serverRoutedTransferPolicy';

import { createDirectTransferImportSessionManager } from '@/machines/transfer/directTransferImportSession';
import { DirectTransferImportOpenRequestSchema } from '@/machines/transfer/directTransferImportOpenRequest';
import { createFileTransferPayloadSource, disposeTransferPayloadSource, readTransferPayloadChunk,
  resolveTransferPayloadManifestHash, resolveTransferPayloadSizeBytes, type TransferPayloadSource } from '@/machines/transfer/transferPayloadSource';
import { resolveWorkspaceFileDownloadSource } from '@/transfers/targets/resolveWorkspaceFileDownloadSource';
import type { WorkspaceFinalizeFileOperationsFactory } from '@/transfers/targets/resolveWorkspaceFileUploadTarget';
import { createTransferPathAllowanceRegistry } from '@/transfers/targets/createTransferPathAllowanceRegistry';
import { executeConfiguredFilesystemEffect, invalidOperation,
  type FilesystemEffectConfiguration } from './filesystemEffectOperation';
import { createFilesystemEffectEntryOwner } from './filesystemEffectEntries';
import { hasFilesystemEffectTransferCustody } from './filesystemEffectTransferCustody';
import { registerFilesystemStatFileHandler } from './pathMutationExecution';
import { registerWorkspaceFileSearchHandler } from '../workspaceFileSearch';
import { registerWorkspaceFileListHandler } from '../workspaceFileList';
import type { DirectoryPreflightRefusal } from '@/session/creation/directoryPreflightDiagnostic';
import { persistSessionMedia } from '@/session/media/persistSessionMedia';
import { SessionMediaOriginV1Schema } from '@happier-dev/protocol/sessions/messages/sessionMediaV1';
import { asHostProtocolZod } from '@/plugins/runtime/protocolComposableZodAdapter';
import { openLocalWorktreeCheckout } from './worktreeCheckout';
import { DatabaseAccessSummaryV1Schema, DatabaseOperationInputV1Schema } from '@happier-dev/plugin-sdk/database';
import { executeNativeSessionSqliteRead } from './readFileExecution';

const integer = z.number().check(z.int(), z.nonnegative());
const id = z.string().check(z.minLength(1));
const transferMethods = [RPC_METHODS.DAEMON_TRANSFER_DOWNLOAD_INIT, RPC_METHODS.DAEMON_TRANSFER_DOWNLOAD_CHUNK,
  RPC_METHODS.DAEMON_TRANSFER_DOWNLOAD_FINALIZE, RPC_METHODS.DAEMON_TRANSFER_DOWNLOAD_ABORT,
  RPC_METHODS.DAEMON_TRANSFER_UPLOAD_INIT, RPC_METHODS.DAEMON_TRANSFER_UPLOAD_CHUNK,
  RPC_METHODS.DAEMON_TRANSFER_UPLOAD_FINALIZE, RPC_METHODS.DAEMON_TRANSFER_UPLOAD_ABORT] as const;
const finiteAdmission = z.strictObject({ homeId: id, accountId: id, grantId: id });
const commandSchema = z.discriminatedUnion('kind', [
  NativeSessionDirectoryCommandSchema,
  z.strictObject({ kind: z.literal('action'), actionId: z.string(), input: z.unknown() }),
  z.strictObject({ kind: z.literal('rpc'), method: z.enum(transferMethods), input: z.unknown() }),
  z.strictObject({ kind: z.literal('filesystem.rpc'), method: z.string(), input: z.unknown() }),
  z.strictObject({ kind: z.literal('rpc.download.describe'), downloadId: id, includeManifest: z.boolean() }),
  z.strictObject({ kind: z.literal('rpc.upload.readCompleted'), uploadId: id, offset: integer, length: integer }),
  z.strictObject({ kind: z.literal('download.open'), path: z.string(), asZip: z.boolean() }),
  z.strictObject({ kind: z.literal('download.read'), sourceId: id, offset: integer, length: integer }),
  z.strictObject({ kind: z.literal('download.close'), sourceId: id }),
  z.strictObject({ kind: z.literal('upload.open'), input: DirectTransferImportOpenRequestSchema, stageId: z.optional(id), finite: z.optional(z.boolean()) }),
  z.strictObject({ kind: z.literal('upload.chunk'), uploadId: id, index: integer, admission: z.optional(finiteAdmission),
    contentBase64: z.optional(z.string()), payloadBase64: z.optional(z.string()), encryptedDataKeyEnvelopeBase64: z.optional(z.string()) }),
  z.strictObject({ kind: z.literal('upload.finalize'), uploadId: id, stageId: z.optional(id),
    admission: z.optional(finiteAdmission), encryptedDataKeyEnvelopeBase64: z.optional(z.string()) }),
  z.strictObject({ kind: z.literal('upload.abort'), uploadId: id }),
  z.strictObject({ kind: z.literal('entry.export'), input: z.unknown() }),
  z.strictObject({ kind: z.literal('entry.resolve'), sourceId: id, transferId: id }),
  z.strictObject({ kind: z.literal('entry.prepare'), input: z.unknown() }),
  z.strictObject({ kind: z.literal('entry.apply'), stageId: id, payloads: z.unknown() }),
  z.strictObject({ kind: z.literal('entry.close'), stageId: id, retain: z.boolean() }),
  z.strictObject({ kind: z.literal('upload.prepareStage') }),
  z.strictObject({ kind: z.literal('worktree.open'), rootPath: z.string() }),
  z.strictObject({ kind: z.literal('session.sqlite.read'), rootPath: z.string(),
    read: z.strictObject({ input: asHostProtocolZod(DatabaseOperationInputV1Schema),
      access: asHostProtocolZod(DatabaseAccessSummaryV1Schema) }),
    placement: z.strictObject({ serverId: id, accountId: id, machineId: id, installationId: id }),
  }),
  z.strictObject({ kind: z.literal('worktree.readFiles'), paths: z.array(z.string()) }),
  z.strictObject({ kind: z.literal('worktree.readFileRange'), path: z.string(), offset: integer, length: integer }),
  z.strictObject({ kind: z.literal('worktree.listDirectory'), path: z.string() }),
  z.strictObject({ kind: z.literal('worktree.replaceFile'), path: z.string(), expectedHash: z.nullable(z.string()),
    expectedOperandHashes: z.optional(z.record(z.string(), z.nullable(z.string()))),
    source: z.discriminatedUnion('kind', [
      z.strictObject({ kind: z.literal('bytes'), contentBase64: z.string() }),
      z.strictObject({ kind: z.literal('staged'), stageId: id, uploadId: id, sha256: id }),
    ]),
  }),
  // The staged payload is the source; the member persists it into its own Session workspace.
  z.strictObject({ kind: z.literal('session.media.persist'), stageId: id, uploadId: id, input: z.strictObject({
    sessionId: id, messageLocalId: id, role: z.enum(['input', 'output']),
    category: z.enum(['attachment', 'generated', 'tool-artifact']), origin: asHostProtocolZod(SessionMediaOriginV1Schema),
    mimeType: z.string(), fileNameHint: z.optional(z.string()), suggestedName: z.optional(z.string()),
    createdAtMs: z.optional(z.number()),
  }) }),
]);

/** A retained byte owner inside the already admitted native process. Only its
 * parent holds this pipe; no listener, Account credentials, or UID policy lives
 * here. The existing import lifecycle owns hashes, encryption, commit and TTL. */
export function createFilesystemEffectByteOwner(configuration: FilesystemEffectConfiguration, signal?: AbortSignal,
  onDirectoryPreflightRefused?: (diagnostic: DirectoryPreflightRefusal) => void) {
  const sources = new Map<string, TransferPayloadSource>();
  let checkout: Awaited<ReturnType<typeof openLocalWorktreeCheckout>>;
  let closed = false;
  const assertOpen = () => { signal?.throwIfAborted(); if (closed) throw invalidOperation(); };
  const finalizeFileOperations: WorkspaceFinalizeFileOperationsFactory = () => ({ prepareCommit: async () => { assertOpen(); },
    rename, rm,
    copyFile: async (source, destination, mode) => { assertOpen(); await copyFile(source, destination, mode); } });
  const uploads = createDirectTransferImportSessionManager({ accessPolicy: configuration.accessPolicy, finalizeFileOperations });
  const registerSource = async (payload: TransferPayloadSource, name: string) => {
    try {
      const [manifestHash, sizeBytes] = await Promise.all([
        resolveTransferPayloadManifestHash(payload), resolveTransferPayloadSizeBytes(payload),
      ]);
      assertOpen();
      const sourceId = randomUUID();
      sources.set(sourceId, { ...payload, manifestHash, sizeBytes });
      return { sourceId, name, sizeBytes, manifestHash };
    } catch (error) { await disposeTransferPayloadSource(payload); throw error; }
  };
  const entries = createFilesystemEffectEntryOwner(configuration, uploads, registerSource, signal);
  // The Session channel retains multiple transfers. The Machine host retains each transfer individually.
  const rpcStore = new TransferSessionStore({
    ttlMs: cliConfiguration.filesTransferSessionTtlMs,
    expiryTrigger: configuration.sessionAttachment ? 'self' : 'owner',
  });
  const attachmentPathAllowanceRegistry = configuration.sessionAttachment ? createTransferPathAllowanceRegistry() : undefined;
  const rpcHandlers = new Map<string, RpcHandler<unknown, unknown>>();
  const sessionRpcTransferMaxBytes = configuration.sessionRpcTransferMaxBytes === undefined
    ? resolveServerRoutedTransferMaxBytes() : configuration.sessionRpcTransferMaxBytes;
  const registrar: RpcHandlerRegistrar = { registerHandler(method, handler) {
    rpcHandlers.set(method, handler as RpcHandler<unknown, unknown>);
  } };
  // Capability effects were admitted by the parent. Reuse the real service in
  // this member process without returning through its RPC admission handlers.
  const getCapabilities = () => import('../capabilities').then(({ createCliCapabilitiesService }) =>
    createCliCapabilitiesService({ accountContext: { credentials: null, accountSettings: null, accountSettingsWithheld: true },
      ...(configuration.capabilityAgentInstallExecutionScope ? {
        agentInstallExecutionScope: configuration.capabilityAgentInstallExecutionScope,
        agentSharedManagedToolsRoot: configuration.capabilityAgentSharedManagedToolsRoot,
      } : {}),
      ...(configuration.capabilitySessionFactories ? { sessionFactorySource: {
        observations: configuration.capabilitySessionFactories,
        isCurrent: () => !closed && signal?.aborted !== true,
      } } : {}) }));
  registrar.registerHandler<CapabilitiesDetectRequest, CapabilitiesDetectResponse>(RPC_METHODS.CAPABILITIES_DETECT,
    async data => (await getCapabilities()).detect(data, { accountId: configuration.requesterAccountId }));
  registrar.registerHandler<CapabilitiesInvokeRequest, CapabilitiesInvokeResponse>(RPC_METHODS.CAPABILITIES_INVOKE,
    async data => (await getCapabilities()).invoke(data, signal ? { signal } : {}));
  const filesystemDeps = { workingDirectory: configuration.workingDirectory, accessPolicy: configuration.accessPolicy,
    // The parent already admitted the effect. Registered RPC decoding and
    // mutation routing still use their incumbent executor contract here.
    actionExecutor: { execute: async (actionId: string, input: unknown) => ({ ok: true as const,
      result: await executeConfiguredFilesystemEffect(configuration, { actionId, input }, signal) }) },
    getAdditionalAllowedReadDirs: () => configuration.additionalAllowedReadDirs ?? [],
    getAdditionalAllowedReadFiles: () => configuration.additionalAllowedReadFiles ?? [],
    getAdditionalAllowedWriteDirs: () => configuration.additionalAllowedWriteDirs ?? [],
    limits: { listMaxEntries: cliConfiguration.filesDirectoryListMaxEntries,
      treeMaxDepth: cliConfiguration.filesDirectoryTreeMaxDepth, treeMaxNodes: cliConfiguration.filesDirectoryTreeMaxNodes },
    ...(configuration.machineId ? { mutationMachineId: configuration.machineId } : {}) };
  registerFilesystemStatFileHandler(registrar, filesystemDeps);
  let extendedRpcHandlersLoaded: Promise<void> | null = null;
  const ensureExtendedRpcHandlersRegistered = () => {
    extendedRpcHandlersLoaded ??= Promise.all([
      import('@/session/creation/registerSessionCreationTargetPreparationRpc'),
      import('./readFileHandler'),
      import('./writeFileHandler'),
      import('./directoryHandlers'),
      import('./pathMutationHandlers'),
      import('../machineFileBrowser/registerMachineFileBrowserHandlers'),
      import('../workspaceAnchors/registerWorkspaceAnchorHandlers'),
      import('../workspaceFavicon/registerWorkspaceFaviconHandlers'),
    ]).then(([
      { registerSessionCreationDirectoryPreflightRpc },
      { registerReadFileHandler },
      { registerWriteFileHandler },
      { registerDirectoryHandlers },
      { registerFilesystemMutationActionHandlers },
      { registerMachineFileBrowserHandlers },
      { registerWorkspaceAnchorHandlers },
      { registerWorkspaceFaviconHandlers },
    ]) => {
      registerSessionCreationDirectoryPreflightRpc({ rpcHandlerManager: registrar, onDirectoryPreflightRefused });
      registerReadFileHandler(registrar, filesystemDeps);
      registerWriteFileHandler(registrar, filesystemDeps);
      registerDirectoryHandlers(registrar, filesystemDeps);
      registerFilesystemMutationActionHandlers(registrar, filesystemDeps, [
        'daemon.filesystem.rename', 'daemon.filesystem.delete', 'daemon.filesystem.copy',
      ]);
      registerMachineFileBrowserHandlers({
        rpcHandlerManager: registrar,
        workingDirectory: configuration.workingDirectory,
        accessPolicy: configuration.accessPolicy,
        ...(configuration.machineId ? { machineId: configuration.machineId } : {}),
        startAtUserDirectories: configuration.capabilityAgentInstallExecutionScope === 'member',
      });
      const workspaceDeps = { defaultDirectory: configuration.workingDirectory, accessPolicy: configuration.accessPolicy };
      registerWorkspaceAnchorHandlers(registrar, workspaceDeps);
      registerWorkspaceFaviconHandlers(registrar, workspaceDeps);
    });
    return extendedRpcHandlersLoaded;
  };
  registerWorkspaceFileSearchHandler(registrar, configuration.workingDirectory, { accessPolicy: configuration.accessPolicy });
  registerWorkspaceFileListHandler(registrar, configuration.workingDirectory, { accessPolicy: configuration.accessPolicy });
  registerTransferUploadRpcHandlers(registrar, { workingDirectory: configuration.workingDirectory,
    accessPolicy: configuration.accessPolicy, store: rpcStore, sessionRpcTransferMaxBytes, finalizeFileOperations,
    ...(configuration.requesterAccountId ? { requesterAccountId: configuration.requesterAccountId } : {}),
    ...(configuration.sessionAttachment ? {
      sessionAttachment: { ...configuration.sessionAttachment, uploadLocation: 'workspace' as const },
      attachmentUpload: { pathAllowanceRegistry: attachmentPathAllowanceRegistry,
        resolveSessionWorkingDirectory: async () => configuration.workingDirectory },
    } : {}),
    getAdditionalAllowedWriteDirs: () => configuration.additionalAllowedWriteDirs ?? [] });
  registerTransferDownloadRpcHandlers(registrar, { workingDirectory: configuration.workingDirectory,
    accessPolicy: configuration.accessPolicy, store: rpcStore, sessionRpcTransferMaxBytes,
    ...(configuration.sessionAttachment ? { sessionAttachment: configuration.sessionAttachment } : {}),
    getAdditionalAllowedReadDirs: () => attachmentPathAllowanceRegistry
      ? [...(configuration.additionalAllowedReadDirs ?? []), ...attachmentPathAllowanceRegistry.getAdditionalAllowedReadDirs()]
      : configuration.additionalAllowedReadDirs ?? [],
    getAdditionalAllowedReadFiles: () => configuration.additionalAllowedReadFiles ?? [] });
  return {
    async execute(raw: unknown): Promise<unknown> {
      assertOpen();
      const command = commandSchema.parse(raw);
      switch (command.kind) {
        case 'rpc.upload.readCompleted': {
          const artifact = rpcStore.readCompletedUpload(command.uploadId);
          if (!artifact) throw invalidOperation();
          const source = createFileTransferPayloadSource({ filePath: artifact.filePath, sizeBytes: artifact.sizeBytes,
            manifestHash: `sha256:${artifact.sha256}` });
          const bytes = await readTransferPayloadChunk({ source, offset: command.offset, length: command.length });
          assertOpen();
          return { contentBase64: bytes.toString('base64') };
        }
        case 'session.sqlite.read': return await executeNativeSessionSqliteRead(command, filesystemDeps, signal);
        case 'session.directory.prepare': return await executeNativeSessionDirectoryPreparation(command, signal, onDirectoryPreflightRefused);
        case 'filesystem.rpc': {
          if (transferMethods.some(method => method === command.method)) throw invalidOperation();
          let handler = rpcHandlers.get(command.method);
          if (!handler) {
            await ensureExtendedRpcHandlersRegistered();
            handler = rpcHandlers.get(command.method);
          }
          if (!handler) throw Object.assign(invalidOperation(), { code: 'filesystem_identity_custody_unavailable' });
          return await handler(command.input, { signal: signal ?? new AbortController().signal,
            ...(configuration.callerAuthority ? { callerAuthority: configuration.callerAuthority } : {}) });
        }
        case 'rpc.download.describe': {
          const session = rpcStore.getDownloadSession(command.downloadId);
          if (!session) throw invalidOperation();
          let manifestHash: string | undefined;
          if (command.includeManifest) {
            const hash = createHash('sha256');
            const buffer = Buffer.allocUnsafe(64 * 1024);
            let offset = 0;
            while (offset < session.sizeBytes) {
              assertOpen();
              const { bytesRead } = await session.file.read(buffer, 0, Math.min(buffer.length, session.sizeBytes - offset), session.sourceOffsetBytes + offset);
              if (bytesRead === 0) throw invalidOperation();
              hash.update(buffer.subarray(0, bytesRead));
              offset += bytesRead;
            }
            manifestHash = `sha256:${hash.digest('hex')}`;
          }
          return { nextIndex: session.nextIndex, sizeBytes: session.sizeBytes,
            ...(manifestHash ? { manifestHash } : {}) };
        }
        case 'rpc': {
          if (!configuration.sessionAttachment && !hasFilesystemEffectTransferCustody(command.method, command.input)) return { response: { success: false,
              errorCode: 'filesystem_identity_custody_unavailable', error: 'This transfer custody is unavailable in the native operation' } };
          const handler = rpcHandlers.get(command.method);
          if (!handler) throw invalidOperation();
          const response = await handler(command.input, { signal: signal ?? new AbortController().signal });
          const result = response && typeof response === 'object' ? response : null;
          const input = command.input && typeof command.input === 'object' ? command.input : null;
          const uploadId: unknown = result && Reflect.get(result, 'uploadId') || input && Reflect.get(input, 'uploadId');
          const downloadId: unknown = result && Reflect.get(result, 'downloadId') || input && Reflect.get(input, 'downloadId');
          const expiresAt = typeof uploadId === 'string' ? rpcStore.getUploadSession(uploadId)?.expiresAt
            : typeof downloadId === 'string' ? rpcStore.getDownloadSession(downloadId)?.expiresAt : undefined;
          const handle = configuration.sessionAttachment && command.method === RPC_METHODS.DAEMON_TRANSFER_UPLOAD_FINALIZE
            && result && Reflect.get(result, 'success') === true
            ? SessionAttachmentHandleV1Schema.safeParse(Reflect.get(result, 'attachmentHandle')) : null;
          const issuedAttachment = handle?.success ? rpcStore.getIssuedAttachment(handle.data) : null;
          const completedUpload = typeof uploadId === 'string' && command.method === RPC_METHODS.DAEMON_TRANSFER_UPLOAD_FINALIZE
            && result && Reflect.get(result, 'success') === true ? rpcStore.readCompletedUpload(uploadId) : null;
          return { response, ...(expiresAt === undefined ? {} : { expiresAt }),
            ...(completedUpload ? { completedUpload } : {}),
            ...(issuedAttachment ? { issuedAttachment } : {}) };
        }
        case 'action': return await executeConfiguredFilesystemEffect(configuration,
          { actionId: command.actionId, input: command.input }, signal);
        case 'download.open': {
          const resolved = await resolveWorkspaceFileDownloadSource({ workingDirectory: configuration.workingDirectory,
            path: command.path, asZip: command.asZip, accessPolicy: configuration.accessPolicy,
            additionalAllowedReadDirs: configuration.additionalAllowedReadDirs,
            additionalAllowedReadFiles: configuration.additionalAllowedReadFiles });
          if (!resolved.success) return resolved;
          const source = resolved.source;
          const payload = createFileTransferPayloadSource({ filePath: source.filePath, name: source.name, sizeBytes: source.sizeBytes,
            ...(source.deleteFileOnClose ? { dispose: () => rm(source.filePath, { force: true }) } : {}) });
          return { success: true, ...await registerSource(payload, source.name) };
        }
        case 'download.read': {
          const source = sources.get(command.sourceId);
          if (!source) throw invalidOperation();
          const bytes = await readTransferPayloadChunk({ source, offset: command.offset, length: command.length });
          assertOpen();
          return { contentBase64: bytes.toString('base64') };
        }
        case 'download.close': {
          const source = sources.get(command.sourceId);
          sources.delete(command.sourceId);
          await disposeTransferPayloadSource(source);
          return { success: true };
        }
        case 'upload.open': {
          if (command.input.t !== 'session_file_upload_v1') throw invalidOperation();
          if (command.stageId) return await entries.openUpload(command.stageId, command.input, command.finite);
          // Additional extents are host-granted in the fixed configuration,
          // never promoted from an upload's public request.
          return await uploads.openTrustedImportSession({ ...command.input,
            additionalAllowedWriteDirs: configuration.additionalAllowedWriteDirs }, undefined, undefined, command.finite);
        }
        case 'upload.chunk': {
          const response = await uploads.writeImportTransferChunk(command);
          return { response, expiresAt: uploads.readImportSessionExpiry(command.uploadId) };
        }
        case 'upload.finalize': return command.stageId
          ? await entries.finalizeUpload(command.stageId, command) : await uploads.finalizeImportTransferSession(command);
        case 'upload.abort': return await uploads.abortImportTransferSession(command) ?? { aborted: true };
        case 'entry.export': return await entries.openExport(command.input);
        case 'entry.resolve': return await entries.resolveExport(command.sourceId, command.transferId);
        case 'entry.prepare': return await entries.prepare(command.input);
        case 'entry.apply': return await entries.apply(command.stageId, command.payloads);
        case 'entry.close': return await entries.close(command.stageId, command.retain);
        case 'upload.prepareStage': return entries.prepareStaging();
        case 'worktree.open': {
          if (checkout) throw invalidOperation();
          checkout = await openLocalWorktreeCheckout({ rootPath: command.rootPath, accessPolicy: configuration.accessPolicy, signal });
          return !!checkout;
        }
        case 'worktree.readFiles': {
          if (!checkout) throw invalidOperation();
          const files = await checkout.readFiles(command.paths);
          return files.map(bytes => bytes ? Buffer.from(bytes).toString('base64') : null);
        }
        case 'worktree.readFileRange': {
          if (!checkout) throw invalidOperation();
          const result = await checkout.readFileRange(command);
          return result ? { sizeBytes: result.sizeBytes, contentBase64: Buffer.from(result.bytes).toString('base64') } : null;
        }
        case 'worktree.listDirectory': {
          if (!checkout) throw invalidOperation();
          return await checkout.listDirectory(command.path) ?? null;
        }
        case 'worktree.replaceFile': {
          if (!checkout) throw invalidOperation();
          const source = command.source.kind === 'bytes'
            ? { kind: 'bytes' as const, bytes: Buffer.from(command.source.contentBase64, 'base64') }
            : { kind: 'staged' as const, sha256: command.source.sha256,
              path: entries.readFinalizedPayloadPath(command.source.stageId, command.source.uploadId).path };
          return await checkout.replace({ path: command.path, expectedHash: command.expectedHash,
            expectedOperandHashes: command.expectedOperandHashes, source });
        }
        case 'session.media.persist': {
          const staged = entries.readFinalizedPayloadPath(command.stageId, command.uploadId);
          const { mimeType, fileNameHint, ...input } = command.input;
          return await persistSessionMedia({ workingDirectory: configuration.workingDirectory,
            accessPolicy: configuration.accessPolicy, sourceAccessPolicy: { kind: 'restrictedRoots', roots: [staged.directory] },
            pathAllowanceRegistry: createTransferPathAllowanceRegistry(),
            input: { ...input, source: { kind: 'local-file', path: staged.path, mimeType,
              ...(fileNameHint === undefined ? {} : { fileNameHint }) } } });
        }
      }
    },
    async dispose(): Promise<void> {
      if (closed) return;
      closed = true;
      const retained = [...sources.values()];
      sources.clear();
      const results = await Promise.allSettled([uploads.close(), rpcStore.dispose(), ...retained.map(disposeTransferPayloadSource)]);
      try { await entries.dispose(); }
      catch (error) { results.push({ status: 'rejected', reason: error }); }
      const failure = results.find(result => result.status === 'rejected');
      if (failure?.status === 'rejected') throw failure.reason;
    },
  };
}
