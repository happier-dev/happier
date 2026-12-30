import { chmod, readdir, mkdir, readFile, symlink, truncate, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { dirname, join, relative } from 'node:path';
import { PassThrough } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod/mini';
import { DaemonFilesystemListRootsResponseSchema } from '@happier-dev/protocol/machines/fileBrowser';
import { computeLineContentHashV1 } from '@happier-dev/protocol';
import { createMaskedBrowserHar } from '@happier-dev/protocol/browser/diagnostics/egress/har';

import { bindTransferEnvelope } from '@happier-dev/transfers';
import { createFiniteUploadSender } from '@happier-dev/transfers/node';
import { SessionAttachmentHandleV1Schema } from '@happier-dev/protocol/transfers/sessions/sessionAttachmentHandleV1';
import { withTempDir } from '@/testkit/fs/tempDir';
import { configuration } from '@/configuration';
import type { RpcHandler, RpcHandlerContext } from '@/api/rpc/types';
import { registerWorkspaceAnchorHandlers } from '../workspaceAnchors/registerWorkspaceAnchorHandlers';
import { registerWorkspaceFaviconHandlers } from '../workspaceFavicon/registerWorkspaceFaviconHandlers';
import { createFilesystemEffectAdmission, createFilesystemEffectRpcRegistrar } from './accessPolicy/filesystemEffectAdmission';
import { startAdmittedTransferTcpProxy } from '@/machines/transfer/admittedTransferTcpProxy.testkit';
import { createDirectTransferImportSessionManager } from '@/machines/transfer/directTransferImportSession';
import { createDirectPeerTransferApp, requestDirectPeerTransferToFile } from '@/machines/transfer/directPeerTransport';
import { createDirectTransferServerLifecycle } from '@/machines/transfer/directTransferServerLifecycle';
import { runFilesystemEffectInternal } from './filesystemEffectInternal';
import { createFilesystemEffectChannel, createFilesystemEffectImportAdapter,
  initializeFilesystemEffectChannel, openFilesystemEffectDownload, openFilesystemEffectEntryExport,
  openFilesystemEffectWorktreeCheckout, prepareFilesystemEffectEntryDestination } from './filesystemEffectChannel';
import { readInlineFilesystemWriteLimit } from './writeFileForRpc';
import { createBrowserDaemonRuntimeActionExecutor } from '@/daemon/browser/actions/runtimeActionExecutor';
import { createBrowserDaemonControlRoutes } from '@/daemon/browser/control/routes';
import { readNativeHarWorkspaceFile, saveNativeHarWorkspaceFile } from '@/daemon/browser/diagnostics/nativeHarWorkspaceFile';
import { createBufferTransferPayloadSource, createFileTransferPayloadSource, readTransferPayloadChunk, resolveTransferPayloadManifestHash,
  resolveTransferPayloadSizeBytes } from '@/machines/transfer/transferPayloadSource';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import type { FilesystemEffectConfiguration } from './filesystemEffectOperation';

const nativeTransferAdmission = { homeId: 'native-home', accountId: 'native-member', grantId: 'native-operation' };

async function openNativePipe(root: string, configuration: Partial<FilesystemEffectConfiguration> = {},
  onDirectoryPreflightRefused?: (diagnostic: unknown) => void) {
  // The process pipes are the genuine OS/process boundary. All native dispatch,
  // path policy, file IO, encryption and mounted transport owners remain real.
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const running = runFilesystemEffectInternal(stdin, stdout).then(() => ({ ok: true as const }), (error: unknown) => {
    stdout.destroy(error instanceof Error ? error : new Error(String(error)));
    return { ok: false as const, error };
  });
  const channel = createFilesystemEffectChannel({ input: stdin, output: stdout, onDirectoryPreflightRefused, dispose: async () => {
    const result = await running;
    if (!result.ok) throw result.error;
  }, privateUploadAdmission: nativeTransferAdmission });
  try {
    await initializeFilesystemEffectChannel(channel, { workingDirectory: root,
      accessPolicy: { kind: 'restrictedRoots', roots: [root] }, ...configuration });
  } catch (error) { await channel.dispose().catch(() => {}); throw error; }
  return channel;
}

describe('native filesystem mounted byte corridor', () => {
  it.skipIf(process.platform !== 'linux')('delivers workspace anchors and favicons for an admitted native member', async () => {
    await withTempDir('native-workspace-metadata-', async root => {
      await writeFile(join(root, 'index.ts'), 'const first = 1;\nconst moved = 2;\n');
      const icon = '<svg xmlns="http://www.w3.org/2000/svg" />';
      await writeFile(join(root, 'favicon.svg'), icon);
      const handlers = new Map<string, RpcHandler<unknown, unknown>>();
      const rpc = createFilesystemEffectRpcRegistrar({ registerHandler(method, handler) {
        handlers.set(method, handler as RpcHandler<unknown, unknown>);
      } }, createFilesystemEffectAdmission({
        resolveHomeServerIdentityId: async () => 'native-home',
        async executeNativeRpc({ identity, method, input }) {
          const channel = await openNativePipe(root, { requesterAccountId: identity.requester.accountId,
            capabilityAgentInstallExecutionScope: 'member' });
          try { return await channel.request({ kind: 'filesystem.rpc', method, input }); }
          finally { await channel.dispose(); }
        },
      }));
      const deps = { defaultDirectory: root, accessPolicy: { kind: 'restrictedRoots' as const, roots: [root] } };
      registerWorkspaceAnchorHandlers(rpc, deps);
      registerWorkspaceFaviconHandlers(rpc, deps);
      const invoke = async (method: string, input: unknown, actorAccountId: string) => {
        const context: RpcHandlerContext = {
          signal: new AbortController().signal, callerAuthority: 'present_user',
          machineAdmission: { actorAccountId, custodianAccountId: 'owner', machineId: 'machine',
            installationId: 'installation', role: 'use', encryptionMode: 'plain' },
          verifyMachineAdmissionCurrent: async () => true,
        };
        return await handlers.get(method)!(input, context);
      };
      const cases = [
        { method: RPC_METHODS.WORKSPACE_ANCHORS_RESOLVE, input: { workspacePath: root, comments: [{ id: 'moved',
          filePath: 'index.ts', source: 'file', anchor: { kind: 'line', filePath: 'index.ts', line: 99,
            lineHash: computeLineContentHashV1('const moved = 2;') } }] }, expected: { success: true,
          resolutions: [{ id: 'moved', status: 'hash', resolvedAnchor: { kind: 'line', line: 2 } }] } },
        { method: RPC_METHODS.WORKSPACE_FAVICON_RESOLVE, input: { workspacePath: root }, expected: { success: true,
          found: true, relativePath: 'favicon.svg', contentBase64: Buffer.from(icon).toString('base64') } },
      ];
      for (const { method, input, expected } of cases) {
        const ordinary = await invoke(method, input, 'owner');
        expect(ordinary, method).toMatchObject(expected);
        expect.soft(await invoke(method, input, nativeTransferAdmission.accountId), method).toEqual(ordinary);
      }
    });
  });

  it('reads the exact byte range and file size through the admitted native worktree', async () => {
    await withTempDir('native-worktree-range-', async root => {
      const checkout = join(root, 'checkout');
      await mkdir(checkout);
      await writeFile(join(checkout, 'image.png'), Buffer.from([8, 0, 0xff]));
      const channel = await openNativePipe(root);
      try {
        const port = await openFilesystemEffectWorktreeCheckout(channel, checkout);
        await expect(port?.readFileRange({ path: 'image.png', offset: 1, length: 4 }))
          .resolves.toEqual({ bytes: Buffer.from([0, 0xff]), sizeBytes: 3 });
        await expect(port?.readFileRange({ path: 'missing.png', offset: 0, length: 4 })).resolves.toBeUndefined();
        await expect(port?.readFileRange({ path: '../outside.png', offset: 0, length: 4 }))
          .rejects.toMatchObject({ code: 'access_denied' });
      } finally { await channel.dispose(); }
    });
  });

  it('saves and reads an isolated 5 MB HAR without dropping or reordering bytes', async () => {
    await withTempDir('native-browser-har-', async rootPath => {
      const recordingFile = 'answers.har';
      const bytes = JSON.stringify(createMaskedBrowserHar(Array.from({ length: 10 }, (_, index) => ({
        url: `https://catalog.test/items?page=${index}`, method: 'GET', startedAtMs: index, durationMs: 1, status: 200,
        responseBody: { mimeType: 'text/plain', text: `fixture-answer-é-${index}\n`.repeat(25_000) },
      }))));
      const expected = Buffer.from(bytes);
      const hash = createHash('sha256').update(expected).digest('hex');
      const writer = await openNativePipe(rootPath);
      try {
        expect(await saveNativeHarWorkspaceFile(writer, { rootPath, recordingFile, bytes }))
          .toEqual({ recordingFile, hash });
      } finally { await writer.dispose(); }

      const saved = await readFile(join(rootPath, recordingFile));
      expect(saved.equals(expected)).toBe(true);
      const reader = await openNativePipe(rootPath);
      try {
        const replayed = await readNativeHarWorkspaceFile(reader, { rootPath, path: recordingFile });
        expect(replayed.equals(saved)).toBe(true);
      } finally { await reader.dispose(); }
    });
  });

  it('returns the native upload refusal through the Agent Action for a HAR one byte above the upload limit', async () => {
    await withTempDir('native-browser-har-too-large-', async rootPath => {
      const sessionId = 'recording-session';
      const recordingFile = 'too-large.har';
      const har = createMaskedBrowserHar([]);
      const empty = JSON.stringify(har);
      const bytes = empty.padEnd(configuration.filesUploadMaxFileBytes + 1);
      const channel = await openNativePipe(rootPath);
      try {
        const execute = createBrowserDaemonRuntimeActionExecutor({
          featureGate: { isEnabled: () => true, refresh: async () => {} },
          control: createBrowserDaemonControlRoutes({
            broker: { dispatchCommand: async () => { throw new Error('No browser commands expected during save'); } },
            // Chromium provides the reviewed recording. The native upload and Action result are real.
            har: {
              start: async () => false,
              stop: async () => null,
              browserForOwner: () => sessionId,
              review: async () => ({ entries: har.log.entries, partial: false, bytes }),
            },
            saveReviewedHar: (input, context) =>
              saveNativeHarWorkspaceFile(channel, { ...input, rootPath, signal: context.signal }),
          }),
        });
        await expect(execute({
          actionId: 'browser.har.record.save',
          context: { surface: 'agent', authority: 'account_automation', defaultSessionId: sessionId,
            runtimeAccountId: nativeTransferAdmission.accountId },
          input: { recordingFile },
        })).resolves.toEqual({ ok: false, errorCode: 'request_too_large', error: 'File exceeds upload size limit' });
        await expect(readFile(join(rootPath, recordingFile))).rejects.toMatchObject({ code: 'ENOENT' });
      } finally { await channel.dispose(); }
    });
  });

  it('uses the native worktree for reads and a staged guarded replacement above the inline threshold', async () => {
    await withTempDir('native-worktree-', async root => {
      const checkout = join(root, 'checkout');
      await mkdir(checkout);
      await writeFile(join(checkout, 'operand.html'), 'operand');
      const channel = await openNativePipe(root);
      try {
        const port = await openFilesystemEffectWorktreeCheckout(channel, checkout);
        expect(await port?.readFiles(['operand.html', 'missing.html'])).toEqual([Buffer.from('operand'), undefined]);
        const bytes = Buffer.alloc(readInlineFilesystemWriteLimit() + 1, 0x80);
        const expectedHash = createHash('sha256').update('operand').digest('hex');
        await expect(port?.replaceFile({ path: 'design.json', expectedHash: null,
          expectedOperandHashes: { 'operand.html': expectedHash }, bytes }))
          .resolves.toEqual({ success: true, hash: createHash('sha256').update(bytes).digest('hex') });
        await expect(readFile(join(checkout, 'design.json'))).resolves.toEqual(bytes);
        await expect(port?.replaceFile({ path: 'another.json', expectedHash: null,
          expectedOperandHashes: { 'operand.html': null }, bytes: Buffer.from('new') }))
          .resolves.toMatchObject({ success: false, errorCode: 'expected_file_absent' });
        await expect(readFile(join(checkout, 'another.json'))).rejects.toMatchObject({ code: 'ENOENT' });
      } finally { await channel.dispose(); }
    });
  });

  it.skipIf(process.platform === 'win32')('starts member roots and directory preflight beyond traverse-only parents without listing them', async () => {
    await withTempDir('member-browser-traverse-', async root => {
      const parent = join(root, 'members');
      const home = join(parent, 'member');
      const workspace = join(home, 'workspace');
      const neighbor = join(parent, 'neighbor');
      await mkdir(workspace, { recursive: true });
      await mkdir(neighbor, { mode: 0o000 });
      await chmod(parent, 0o111);
      vi.stubEnv('HOME', home);
      vi.spyOn(process, 'cwd').mockReturnValue(workspace);
      const channel = await openNativePipe(workspace, { accessPolicy: { kind: 'osUser' }, capabilityAgentInstallExecutionScope: 'member' });
      try {
        await expect(readdir(parent)).rejects.toMatchObject({ code: 'EACCES' });
        const result = DaemonFilesystemListRootsResponseSchema.parse(await channel.request({ kind: 'filesystem.rpc',
          method: RPC_METHODS.DAEMON_FILESYSTEM_LIST_ROOTS, input: {} }));
        expect(result).toMatchObject({ ok: true, roots: [{ path: home }, { path: workspace }] });
        if (!result.ok) throw new Error(result.error);
        for (const { path } of result.roots) {
          await expect(channel.request({ kind: 'filesystem.rpc', method: RPC_METHODS.DAEMON_FILESYSTEM_LIST_DIRECTORY,
            input: { path, includeFiles: false } })).resolves.toMatchObject({ ok: true, path });
          await expect(channel.request({ kind: 'filesystem.rpc', method: RPC_METHODS.DAEMON_SESSION_CREATION_DIRECTORY_PREFLIGHT,
            input: { directory: { kind: 'path', path } } })).resolves.toMatchObject({ ok: true, directory: path });
        }
        await expect(channel.request({ kind: 'filesystem.rpc', method: RPC_METHODS.DAEMON_FILESYSTEM_LIST_DIRECTORY,
          input: { path: neighbor } })).resolves.toMatchObject({ ok: false, errorCode: 'EACCES' });
      } finally {
        await channel.dispose();
        vi.restoreAllMocks(); vi.unstubAllEnvs();
        await chmod(parent, 0o700); await chmod(neighbor, 0o700);
      }
    });
  });

  it('keeps worker preflight file paths private and returns the typed public cause', async () => {
    await withTempDir('happier-native-preflight-diagnostic-', async root => {
      const folder = join(root, 'not-a-folder');
      await writeFile(folder, 'file');
      const diagnostics: unknown[] = [];
      const channel = await openNativePipe(root, {}, diagnostic => diagnostics.push(diagnostic));
      const invoke = (path: string) => channel.request({ kind: 'filesystem.rpc',
        method: RPC_METHODS.DAEMON_SESSION_CREATION_DIRECTORY_PREFLIGHT,
        input: { directory: { kind: 'path', path } } });
      try {
        const refused = await invoke(folder);
        expect(refused).toMatchObject({ ok: false, code: 'invalid_directory',
          launchError: { failureCause: { phase: 'workspace', code: 'workspace_not_directory' } } });
        expect(JSON.stringify(refused)).not.toContain(folder);
        expect(diagnostics).toEqual([{
          branch: 'directory_readiness', directoryKind: 'path', requestedDirectory: folder, directory: folder,
          ...(process.geteuid ? { effectiveUid: process.geteuid() } : {}),
        }]);
        await expect(invoke(root)).resolves.toMatchObject({ ok: true, directory: root });
        expect(diagnostics).toHaveLength(1);
        await expect(invoke('relative/path')).resolves.toEqual({ ok: false, code: 'invalid_directory' });
        expect(diagnostics).toHaveLength(2);
        expect(diagnostics[1]).toEqual({ branch: 'canonical_path', directoryKind: 'path',
          requestedDirectory: 'relative/path', ...(process.geteuid ? { effectiveUid: process.geteuid() } : {}) });
      } finally { await channel.dispose(); }
    });
  });

  it('retains Session attachment custody through upload, finalization and handle-only previews', async () => {
    await withTempDir('happier-native-attachment-', async root => {
      const member = join(root, 'member-a');
      const neighbor = join(root, 'member-b');
      await mkdir(member); await mkdir(neighbor);
      const channel = await openNativePipe(member, { sessionAttachment: { sessionId: 'session-a' } });
      const foreign = await openNativePipe(neighbor, { sessionAttachment: { sessionId: 'session-b' } });
      const phases: string[] = [];
      const invoke = (method: string, input: unknown) => {
        phases.push(method);
        return channel.request({ kind: 'rpc', method, input });
      };
      const chunkSize = configuration.filesTransferChunkBytes;
      const bytes = Buffer.alloc(2 * chunkSize + 1, 0x80);
      bytes[chunkSize] = 0xff;
      const request = { t: 'session_attachment_upload_v1', sessionId: 'session-a',
        messageLocalId: 'message-a', attachmentId: 'attachment-a', fileName: 'notes.dat', sizeBytes: bytes.length,
        uploadLocation: 'os_temp', workspaceRelativeDir: '.happier/attachments',
        vcsIgnoreStrategy: 'none', vcsIgnoreWritesEnabled: false };
      try {
        for (const input of [
          { ...request, sessionId: 'session-b' },
          { t: 'session_file_upload_v1', path: 'generic.dat', sizeBytes: 0 },
          { t: 'composer_media_stage_upload_v1', path: 'generic.dat', sizeBytes: 0 },
          { ...request, workspaceRelativeDir: '../member-b' },
        ]) await expect(invoke(RPC_METHODS.DAEMON_TRANSFER_UPLOAD_INIT, input))
          .resolves.toMatchObject({ response: { success: false } });

        // Caller workspace hints cannot replace the host-fixed Session directory.
        phases.length = 0;
        const opened = z.object({ response: z.object({ success: z.literal(true), uploadId: z.string(),
          chunkSizeBytes: z.number() }), expiresAt: z.number() }).parse(
          await invoke(RPC_METHODS.DAEMON_TRANSFER_UPLOAD_INIT, { ...request,
            workingDirectory: neighbor, workspaceRootPath: neighbor }));
        expect(opened.response.chunkSizeBytes).toBe(chunkSize);
        for (let index = 0; index < 3; index++) {
          const contentBase64 = bytes.subarray(index * chunkSize, (index + 1) * chunkSize).toString('base64');
          await expect(invoke(RPC_METHODS.DAEMON_TRANSFER_UPLOAD_CHUNK, { uploadId: opened.response.uploadId, index, contentBase64 }))
            .resolves.toMatchObject({ response: { success: true } });
        }
        const finalized = z.object({ response: z.object({ success: z.literal(true), attachmentHandle: SessionAttachmentHandleV1Schema }),
          issuedAttachment: z.object({ handle: SessionAttachmentHandleV1Schema, filePath: z.string(),
            displayPath: z.string(), name: z.string(), sizeBytes: z.number(), attachmentId: z.string() }) }).parse(
          await invoke(RPC_METHODS.DAEMON_TRANSFER_UPLOAD_FINALIZE, { uploadId: opened.response.uploadId }));
        expect(finalized.issuedAttachment).toMatchObject({ handle: finalized.response.attachmentHandle,
          name: 'notes.dat', sizeBytes: bytes.length, attachmentId: 'attachment-a' });
        expect(finalized.issuedAttachment.filePath.startsWith(join(member, '.happier', 'attachments'))).toBe(true);
        expect(await readFile(finalized.issuedAttachment.filePath)).toEqual(bytes);
        expect(phases).toEqual([RPC_METHODS.DAEMON_TRANSFER_UPLOAD_INIT,
          ...Array(3).fill(RPC_METHODS.DAEMON_TRANSFER_UPLOAD_CHUNK), RPC_METHODS.DAEMON_TRANSFER_UPLOAD_FINALIZE]);

        const preview = { t: 'session_attachment_download_v1', attachmentHandle: finalized.response.attachmentHandle };
        for (const input of [
          { ...preview, attachmentHandle: { ...preview.attachmentHandle, sessionId: 'session-b' } },
          { ...preview, attachmentHandle: { ...preview.attachmentHandle, id: 'forged-handle' } },
          { ...preview, path: finalized.issuedAttachment.filePath },
          { t: 'session_file_download_v1', path: finalized.issuedAttachment.filePath },
        ]) await expect(invoke(RPC_METHODS.DAEMON_TRANSFER_DOWNLOAD_INIT, input))
          .resolves.toMatchObject({ response: { success: false } });
        await expect(foreign.request({ kind: 'rpc', method: RPC_METHODS.DAEMON_TRANSFER_DOWNLOAD_INIT,
          input: { ...preview, attachmentHandle: { ...preview.attachmentHandle, sessionId: 'session-b' } } }))
          .resolves.toMatchObject({ response: { success: false } });

        const filePath = finalized.issuedAttachment.filePath;
        const replacement = Buffer.from(bytes);
        replacement[chunkSize] = 0x42;
        const originalDigest = await resolveTransferPayloadManifestHash(createFileTransferPayloadSource({ filePath }));
        const canceledDownload = z.object({ response: z.object({ success: z.literal(true), downloadId: z.string() }) })
          .parse(await invoke(RPC_METHODS.DAEMON_TRANSFER_DOWNLOAD_INIT, preview));
        const canceledId = canceledDownload.response.downloadId;
        await expect(invoke(RPC_METHODS.DAEMON_TRANSFER_DOWNLOAD_ABORT, { downloadId: canceledId }))
          .resolves.toMatchObject({ response: { success: true } });
        await expect(invoke(RPC_METHODS.DAEMON_TRANSFER_DOWNLOAD_CHUNK, { downloadId: canceledId, index: 0 }))
          .resolves.toMatchObject({ response: { success: false } });
        const openedDownloads = new Set([canceledId]);
        // Retry the issued handle after abort, then preview it after a same-size edit.
        for (const expected of [bytes, replacement]) {
          if (expected === replacement) await writeFile(filePath, replacement);
          phases.length = 0;
          const { response: { downloadId, chunkSizeBytes } } = z.object({ response: z.object({ success: z.literal(true),
            downloadId: z.string(), chunkSizeBytes: z.number() }) }).parse(await invoke(RPC_METHODS.DAEMON_TRANSFER_DOWNLOAD_INIT, preview));
          expect(chunkSizeBytes).toBe(chunkSize);
          openedDownloads.add(downloadId);
          const received: Uint8Array[] = [];
          for (let index = 0; index < 3; index++) {
            const { response } = z.object({ response: z.object({ success: z.literal(true), contentBase64: z.string(), isLast: z.boolean() }) }).parse(
              await invoke(RPC_METHODS.DAEMON_TRANSFER_DOWNLOAD_CHUNK, { downloadId, index }));
            expect(response.isLast).toBe(index === 2);
            received.push(Buffer.from(response.contentBase64, 'base64'));
          }
          expect(Buffer.concat(received)).toEqual(expected);
          await expect(invoke(RPC_METHODS.DAEMON_TRANSFER_DOWNLOAD_FINALIZE, { downloadId }))
            .resolves.toMatchObject({ response: { success: true } });
          expect(phases).toEqual([RPC_METHODS.DAEMON_TRANSFER_DOWNLOAD_INIT,
            ...Array(3).fill(RPC_METHODS.DAEMON_TRANSFER_DOWNLOAD_CHUNK), RPC_METHODS.DAEMON_TRANSFER_DOWNLOAD_FINALIZE]);
        }
        expect(openedDownloads.size).toBe(3);
        const editedSource = await openFilesystemEffectDownload(channel, { path: relative(member, filePath), asZip: false });
        try {
          const digest = await resolveTransferPayloadManifestHash(editedSource);
          expect(digest).toBe(await resolveTransferPayloadManifestHash(createFileTransferPayloadSource({ filePath })));
          expect(digest).not.toBe(originalDigest);
        } finally { await editedSource.dispose?.(); }

        const zipRoot = join(member, 'zip-fixture');
        await mkdir(zipRoot);
        await writeFile(join(zipRoot, 'notes.dat'), replacement);
        const zipSource = await openFilesystemEffectDownload(channel, { path: relative(member, zipRoot), asZip: true });
        try {
          const sizeBytes = await resolveTransferPayloadSizeBytes(zipSource);
          const archive = await readTransferPayloadChunk({ source: zipSource, offset: 0, length: sizeBytes });
          expect(archive).toHaveLength(sizeBytes);
          expect(await resolveTransferPayloadManifestHash(zipSource))
            .toBe(await resolveTransferPayloadManifestHash(createBufferTransferPayloadSource(archive)));
        } finally { await zipSource.dispose?.(); }

        const savedEntries = (await readdir(dirname(filePath))).sort();
        const aborted = z.object({ response: z.object({ success: z.literal(true), uploadId: z.string() }) }).parse(
          await invoke(RPC_METHODS.DAEMON_TRANSFER_UPLOAD_INIT,
            { ...request, messageLocalId: 'message-b', attachmentId: 'attachment-b', fileName: 'cancelled.dat' }));
        await expect(invoke(RPC_METHODS.DAEMON_TRANSFER_UPLOAD_ABORT, { uploadId: aborted.response.uploadId }))
          .resolves.toMatchObject({ response: { success: true } });
        await expect(invoke(RPC_METHODS.DAEMON_TRANSFER_UPLOAD_FINALIZE, { uploadId: aborted.response.uploadId }))
          .resolves.toMatchObject({ response: { success: false } });
        expect((await readdir(dirname(filePath))).sort()).toEqual(savedEntries);
      } finally {
        await foreign.dispose(); await channel.dispose();
      }
    });
  });

  it('keeps Machine native transfer custody generic and refuses attachment intake', async () => {
    await withTempDir('happier-native-machine-transfer-', async root => {
      const channel = await openNativePipe(root);
      const invoke = (method: string, input: unknown) => channel.request({ kind: 'rpc', method, input });
      try {
        await expect(invoke(RPC_METHODS.DAEMON_TRANSFER_UPLOAD_INIT, { t: 'session_attachment_upload_v1',
          sessionId: 'session-a', messageLocalId: 'message-a', fileName: 'notes.dat', sizeBytes: 0 }))
          .resolves.toMatchObject({ response: { success: false, errorCode: 'filesystem_identity_custody_unavailable' } });
        const opened = z.object({ response: z.object({ success: z.literal(true), uploadId: z.string() }) }).parse(
          await invoke(RPC_METHODS.DAEMON_TRANSFER_UPLOAD_INIT, { t: 'session_file_upload_v1', path: 'generic.dat', sizeBytes: 0 }));
        await expect(invoke(RPC_METHODS.DAEMON_TRANSFER_UPLOAD_ABORT, { uploadId: opened.response.uploadId }))
          .resolves.toMatchObject({ response: { success: true } });
      } finally { await channel.dispose(); }
    });
  });

  it('dispatches admitted capabilities through the native service with requester Account metadata', async () => {
    await withTempDir('happier-native-capabilities-', async root => {
      const channel = await openNativePipe(root);
      const invoke = (method: string, input: unknown) => channel.request({ kind: 'filesystem.rpc', method, input });
      try {
        await expect(invoke(RPC_METHODS.CAPABILITIES_DETECT, {
          requests: [{ id: 'tool.acpAgentInventory', params: { definitions: [] } }],
        })).resolves.toMatchObject({ protocolVersion: 1, results: {
          'tool.acpAgentInventory': { ok: false, error: { code: 'account-unavailable' } },
        } });
        await expect(invoke(RPC_METHODS.CAPABILITIES_INVOKE, { id: 'cli.claude', method: 'unknown' }))
          .resolves.toMatchObject({ ok: false, error: { code: 'unsupported-method' } });
        await expect(invoke('unknown.native.method', {}))
          .rejects.toMatchObject({ code: 'filesystem_identity_custody_unavailable' });
      } finally { await channel.dispose(); }
      const selectedAccountChannel = await openNativePipe(root, { requesterAccountId: 'member-a' });
      try {
        await expect(selectedAccountChannel.request({ kind: 'filesystem.rpc', method: RPC_METHODS.CAPABILITIES_DETECT,
          input: { requests: [{ id: 'tool.acpAgentInventory', params: { definitions: [] } }] },
        })).resolves.toMatchObject({ protocolVersion: 1, results: {
          'tool.acpAgentInventory': { ok: true, data: { items: [] } },
        } });
      } finally { await selectedAccountChannel.dispose(); }
    });
  });

  it('keeps registered predecessor and current RPC aliases inside the same native effect owner', async () => {
    await withTempDir('happier-native-rpc-alias-', async root => {
      const member = join(root, 'member-a');
      const neighbor = join(root, 'member-b');
      await mkdir(member); await mkdir(neighbor);
      await writeFile(join(member, 'owned.txt'), 'native alias fixture');
      await writeFile(join(neighbor, 'private.txt'), 'neighbor fixture');
      const channel = await openNativePipe(member);
      const invoke = (method: string, input: unknown) => channel.request({ kind: 'filesystem.rpc', method, input });
      try {
        for (const method of ['readFile', 'daemon.filesystem.readFile']) {
          await expect(invoke(method, { path: join(member, 'owned.txt') })).resolves.toMatchObject({
            success: true, content: Buffer.from('native alias fixture').toString('base64'),
          });
          await expect(invoke(method, { path: join(neighbor, 'private.txt') }))
            .resolves.toMatchObject({ success: false, errorCode: 'access_denied' });
        }
        await expect(invoke('listDirectory', { path: member })).resolves.toMatchObject({
          success: true, entries: [expect.objectContaining({ name: 'owned.txt' })],
        });
        const readRootedFile = (path: string) => channel.request({
          kind: 'action', actionId: 'daemon.filesystem.readFile', input: { rootPath: member, path },
        });
        if (process.platform !== 'win32') {
          await symlink('owned.txt', join(member, 'in-root.txt'));
          await symlink(join(neighbor, 'private.txt'), join(member, 'out-of-root.txt'));
          await expect(readRootedFile('in-root.txt')).resolves.toMatchObject({
            success: true, content: Buffer.from('native alias fixture').toString('base64'),
          });
          await expect(readRootedFile('out-of-root.txt')).resolves.toMatchObject({ success: false, errorCode: 'access_denied' });
        }
        const oversizedFile = join(member, 'oversized.txt');
        await writeFile(oversizedFile, '');
        await truncate(oversizedFile, configuration.filesReadMaxBytes + 1);
        await expect(readRootedFile('oversized.txt')).resolves.toMatchObject({ success: false });
        await expect(invoke('writeFile', { path: join(member, 'written.txt'), content: Buffer.from('native write').toString('base64') }))
          .resolves.toMatchObject({ success: true });
        expect(await readFile(join(member, 'written.txt'), 'utf8')).toBe('native write');
        await expect(invoke('daemon.filesystem.writeFile', { rootPath: member, path: 'rooted.txt',
          content: Buffer.from('rooted native write').toString('base64') })).resolves.toMatchObject({ success: true });
        await expect(invoke('daemon.filesystem.copy', { rootPath: member, from: 'rooted.txt', to: 'rooted-copy.txt',
          overwrite: false, recursive: false })).resolves.toMatchObject({ success: true });
        expect(await readFile(join(member, 'rooted-copy.txt'), 'utf8')).toBe('rooted native write');
      } finally { await channel.dispose(); }
    });
  });

  it('captures and installs a prepared directory copy through the same native entry owners', async () => {
    await withTempDir('happier-native-entry-copy-', async root => {
      const member = join(root, 'member-a');
      const neighbor = join(root, 'member-b');
      await mkdir(member); await mkdir(neighbor);
      await mkdir(join(member, 'source'));
      await writeFile(join(member, 'source', 'owned.txt'), 'copied fixture');
      await writeFile(join(neighbor, 'private.txt'), 'neighbor fixture');
      const channel = await openNativePipe(member);
      const exported = await openFilesystemEffectEntryExport(channel, { rootPath: member, path: join(member, 'source'), operationId: 'entry_copy' });
      const destination = await prepareFilesystemEffectEntryDestination(channel, { operationId: 'entry_copy',
        rootPath: member, path: join(member, 'destination'), overwrite: false, recursive: true, expectation: exported.entryTree.expectation });
      try {
        const payloads = [{ transferId: 'entry_copy', source: exported.payloadSource }, ...await Promise.all(exported.entryTree.blobs.map(async blob => ({
          transferId: blob.transferId, source: await exported.onDemandScope.resolvePayloadSourceOnOpen({ transferId: blob.transferId, requestBody: null }),
        })))];
        const imported: Array<{ transferId: string; uploadId: string }> = [];
        for (const payload of payloads) {
          const sizeBytes = await resolveTransferPayloadSizeBytes(payload.source);
          const opened = await destination.importSession.openTrustedImportSession({ t: 'session_file_upload_v1',
            workingDirectory: member, path: 'entry-payload', sizeBytes, overwrite: false });
          if (!opened.success) throw new Error(opened.error);
          const bytes = await readTransferPayloadChunk({ source: payload.source, offset: 0, length: sizeBytes });
          const uploadId = opened.response.uploadId;
          const sender = createFiniteUploadSender(opened.response, nativeTransferAdmission);
          await expect(destination.importSession.writeImportTransferChunk({ uploadId, index: 0,
            admission: nativeTransferAdmission, ...await sender.prepareChunk(0, bytes) })).resolves.toMatchObject({ success: true });
          await expect(destination.importSession.finalizeImportTransferSession({ uploadId, admission: nativeTransferAdmission }))
            .resolves.toMatchObject({ success: true });
          imported.push({ transferId: payload.transferId, uploadId: opened.response.uploadId });
        }
        await expect(destination.apply(imported)).resolves.toMatchObject({ status: 'installed' });
        expect(await readFile(join(member, 'destination', 'owned.txt'), 'utf8')).toBe('copied fixture');
        await expect(openFilesystemEffectEntryExport(channel, { rootPath: neighbor, path: join(neighbor, 'private.txt'), operationId: 'denied_entry' }))
          .rejects.toMatchObject({ code: 'access_denied' });
      } finally { await destination.dispose(false); await exported.payloadSource.dispose(); await channel.dispose(); }
    });
  });

  it.each([false, true])('uploads encrypted mounted bytes (overwrite=%s) into the admitted tree and rejects a neighboring destination before mutation', async overwrite => {
    await withTempDir('happier-native-upload-', async root => {
      const member = join(root, 'member-a');
      const neighbor = join(root, 'member-b');
      await mkdir(member); await mkdir(neighbor);
      await writeFile(join(neighbor, 'private.dat'), 'neighbor fixture');
      if (overwrite) await writeFile(join(member, 'binary.dat'), 'previous admitted contents');
      const channel = await openNativePipe(member);
      const nativeImport = createFilesystemEffectImportAdapter(channel);
      const manager = createDirectTransferImportSessionManager({ accessPolicy: { kind: 'osUser' } });
      const admission = { ...nativeTransferAdmission, accountId: 'member-a' };
      const envelope = bindTransferEnvelope(admission);
      if (envelope.format === 'unavailable') throw new Error('Native transfer envelope unavailable');
      const app = createDirectPeerTransferApp({ readPublishedTransfer: () => null, importSessionManager: manager,
        readTransferEnvelope: () => envelope });
      const scope = { rootPath: member, requesterAccountId: admission.accountId, nativeImport };
      try {
        const bytes = Buffer.from([0, 255, 128, 10]);
        const prepared = await manager.openTrustedImportSession({ t: 'session_file_upload_v1', workingDirectory: member,
          path: 'binary.dat', sizeBytes: bytes.length, overwrite }, scope);
        if (!prepared.success) throw new Error(prepared.error);
        const settlement = manager.waitForImportTransferSettlement(prepared.response.uploadId, scope);
        const sender = createFiniteUploadSender(prepared.response, admission);
        const chunk = await app.inject({ method: 'PUT',
          url: `/machine-transfers/direct/imports/${prepared.response.uploadId}/chunks/0`,
          payload: await sender.prepareChunk(0, bytes) });
        expect(chunk.statusCode).toBe(200);
        const finalized = await app.inject({ method: 'POST', url: `/machine-transfers/direct/imports/${prepared.response.uploadId}/finalize` });
        expect(finalized.statusCode).toBe(200);
        await expect(settlement).resolves.toMatchObject({ success: true });
        expect(await readFile(join(member, 'binary.dat'))).toEqual(bytes);
        expect(manager.countActiveImportSessions()).toBe(0);
        await expect(manager.openTrustedImportSession({ t: 'session_file_upload_v1', workingDirectory: neighbor,
          path: 'private.dat', sizeBytes: bytes.length, overwrite: true,
          additionalAllowedWriteDirs: [neighbor] }, { ...scope, rootPath: neighbor }))
          .resolves.toMatchObject({ success: false });
        expect(await readFile(join(neighbor, 'private.dat'), 'utf8')).toBe('neighbor fixture');
      } finally { await app.close(); await manager.close(); await channel.dispose(); }
    });
  });

  it('serves real mounted binary downloads through native callbacks and refuses cross-root and symlink disclosure', async () => {
    await withTempDir('happier-native-download-', async root => {
      const member = join(root, 'member-a');
      const neighbor = join(root, 'member-b');
      await mkdir(member); await mkdir(neighbor);
      const bytes = Buffer.from([255, 0, 128, 13, 10]);
      await writeFile(join(member, 'binary.dat'), bytes);
      await writeFile(join(neighbor, 'private.dat'), 'neighbor fixture');
      await symlink(join(neighbor, 'private.dat'), join(member, 'link.dat'));
      const channel = await openNativePipe(member);
      const lifecycle = createDirectTransferServerLifecycle({ bindPort: 0, listenerClasses: ['loopback_http'] });
      const { homeId, accountId, grantId } = nativeTransferAdmission;
      const signal = new AbortController().signal;
      let carrier: Awaited<ReturnType<typeof startAdmittedTransferTcpProxy>> | undefined;
      try {
        const source = await openFilesystemEffectDownload(channel, { path: 'binary.dat', asZip: false });
        const published = await lifecycle.publishTransferWhenReady({ transferId: 'native-member-download', payloadSource: source });
        const destinationPath = join(root, 'received.dat');
        const envelope = bindTransferEnvelope(nativeTransferAdmission);
        if (envelope.format === 'unavailable') throw new Error('Native transfer envelope unavailable');
        const admittedCarrier = await startAdmittedTransferTcpProxy(() =>
          lifecycle.resolveFiniteTransferApplicationTarget(grantId, signal, { homeId, accountId }));
        carrier = admittedCarrier;
        const endpointCandidates = published.endpointCandidates.map(candidate => {
          const url = new URL(candidate.url);
          url.port = String(admittedCarrier.localPort);
          return { ...candidate, url: url.toString() };
        });
        await requestDirectPeerTransferToFile({ envelope, transferId: published.transferId, endpointCandidates, destinationPath });
        expect(await readFile(destinationPath)).toEqual(bytes);
        await expect(openFilesystemEffectDownload(channel, { path: join(neighbor, 'private.dat'), asZip: false })).rejects.toThrow();
        await expect(openFilesystemEffectDownload(channel, { path: 'link.dat', asZip: false })).rejects.toThrow();
      } finally { await carrier?.close(); await lifecycle.stop(); await channel.dispose(); }
    });
  });

  it('ends a retained native pipe without leaving an incomplete upload target', async () => {
    await withTempDir('happier-native-upload-close-', async root => {
      const channel = await openNativePipe(root);
      const nativeImport = createFilesystemEffectImportAdapter(channel);
      const prepared = await nativeImport.openTrustedImportSession({ t: 'session_file_upload_v1', workingDirectory: root,
        path: 'incomplete.dat', sizeBytes: 4, overwrite: false });
      expect(prepared.success).toBe(true);
      await channel.dispose();
      await expect(readFile(join(root, 'incomplete.dat'))).rejects.toMatchObject({ code: 'ENOENT' });
      await expect(channel.request({ kind: 'action', actionId: 'daemon.filesystem.listDirectory', input: { rootPath: root, path: '.' } })).rejects.toThrow();
    });
  });
});

it("writes and deletes a Session's secret for the guest whose own computer user runs it", async () => {
  await withTempDir('happier-native-session-secret-', async root => {
    const run = async (request: object) => {
      const stdin = new PassThrough();
      const stdout = new PassThrough();
      stdin.end(`${JSON.stringify({ kind: 'session_secret_file', ...request })}\n`);
      await runFilesystemEffectInternal(stdin, stdout);
      return JSON.parse(String(stdout.read()));
    };
    const path = join(root, 'session-secret-session', 'secret');
    expect(await run({ operation: 'write', path, value: 'guest-value' })).toEqual({ ok: true });
    expect(await readFile(path, 'utf8')).toBe('guest-value');
    expect(await run({ operation: 'remove', path: dirname(path) })).toEqual({ ok: true });
    expect(await readdir(root)).toEqual([]);
  });
});
