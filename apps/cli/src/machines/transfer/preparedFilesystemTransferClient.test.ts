import { copyFile, mkdir, mkdtemp, readdir, readFile, readlink, rename, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { ChildProcess } from 'node:child_process';
import { PassThrough } from 'node:stream';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { createServer } from 'node:net';
import { createHash } from 'node:crypto';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { createActionOperationRunner } from '@/daemon/actionOperations/actionOperationRunner';
import { createActionOperationStore } from '@/daemon/actionOperations/actionOperationStore';
import { createActionOperationRpcHandlers } from '@/daemon/actionOperations/actionOperationRpcHandlers';
import { startAdmittedTransferTcpProxy } from './admittedTransferTcpProxy.testkit';
import { createDirectTransferServerLifecycle } from './directTransferServerLifecycle';
import { createPreparedFilesystemTransferActionExecutor, projectPreparedFilesystemActionResult } from './createPreparedFilesystemTransferActionExecutor';
import { createPreparedFilesystemTransferClient } from './preparedFilesystemTransferClient';
import { FilesystemUploadOutputSchema, type FilesystemPreparedCopyInput, type FilesystemTargetCopyInput } from '@happier-dev/protocol/actions/filesystemActionFamily';
import { prepareWorkspaceEntryExport } from './prepareWorkspaceFileExport';
import { observeWorkspaceSyncEntryAtRoot } from '@/workspaces/sync/workspaceSyncFileRead';
import { readActionOutputDiagnostic } from '@happier-dev/protocol/actions/executor/actionFailureDiagnostic';
import { logger } from '@/ui/logger';
import { createFilesystemEffectChannel, createFilesystemEffectTransferAdapter, initializeFilesystemEffectChannel } from '@/rpc/handlers/fileSystem/filesystemEffectChannel';
import { runFilesystemEffectInternal } from '@/rpc/handlers/fileSystem/filesystemEffectInternal';
import { buildDirectPeerTransferEndpointPath, buildDirectTransferImportSessionEndpointPath, startDirectPeerTransferServer } from './directPeerTransport';
import { TRANSFER_FINALIZE_RECOVERY_REQUIRED_ERROR_CODE } from '@happier-dev/transfers/node';


const sourceReadBoundary = vi.hoisted(() => ({ stream: vi.fn() }));
vi.mock('node:fs', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return { ...actual, createReadStream: (...args: Parameters<typeof actual.createReadStream>) => {
    sourceReadBoundary.stream(args[0]);
    return actual.createReadStream(...args);
  } };
});

const captureBoundary = vi.hoisted(() => ({ written: vi.fn<(path: string) => void>() }));
vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return { ...actual, writeFile: async (...args: Parameters<typeof actual.writeFile>) => {
    await actual.writeFile(...args);
    const [path] = args;
    if (typeof path === 'string' && basename(dirname(path)).startsWith('filesystem-copy-source-')) {
      captureBoundary.written(path);
    }
  } };
});

const nativeProcessBoundary = vi.hoisted(() => ({ spawn: vi.fn() }));
vi.mock('node:child_process', async importOriginal => {
  const original = await importOriginal<typeof import('node:child_process')>();
  nativeProcessBoundary.spawn.mockImplementation(original.spawn);
  return { ...original, spawn: nativeProcessBoundary.spawn };
});

const requestRealHttp = globalThis.fetch;

describe('headless prepared filesystem client', () => {
  it.each([
    ['upload', 'recovery'], ['copy', 'recovery'],
    ['upload', 'generic'], ['copy', 'generic'],
    ['upload', 'malformed'], ['copy', 'malformed'],
  ] as const)('handles a finalize response during %s with a %s body', async (operation, mode) => {
    const directory = await mkdtemp(join(tmpdir(), 'happier-prepared-finalize-'));
    const bytes = Buffer.from([0, 255, 42]);
    const staged = new Map<string, string>();
    const lifecycle = createDirectTransferServerLifecycle({ bindPort: 0, listenerClasses: ['loopback_http'],
      startServer: input => startDirectPeerTransferServer({ ...input, finalizeFileOperations: ({ uploadId, tempPath, destPath }) => {
        staged.set(uploadId, tempPath);
        return { copyFile, rename, rm: async (path, options) => {
          if (path === tempPath || path === destPath) throw Object.assign(new Error('Simulated filesystem cleanup failure'), { code: 'EPERM' });
          await rm(path, options);
        } };
      } }),
    });
    const owner = createPreparedFilesystemTransferActionExecutor({ lifecycle, workingDirectory: directory,
      accessPolicy: { kind: 'restrictedRoots', roots: [directory] } });
    const store = createActionOperationStore();
    let sequence = 0;
    const runner = createActionOperationRunner({ store, generateOperationId: () => `finalize-${++sequence}`,
      resolveAction: actionId => ({ actionId, title: 'File transfer', operation: { version: 1, visibility: 'activity',
        progress: 'reported', presentation: { onStart: 'activity' } } }) });
    const client = createPreparedFilesystemTransferClient({
      openMachineTunnel: async ({ targetMachineId }) => {
        const admission = { homeId: 'home', accountId: 'account', grantId: `${targetMachineId}-finalize` };
        const proxy = await startAdmittedTransferTcpProxy(() => lifecycle.resolveFiniteTransferApplicationTarget(
          admission.grantId, new AbortController().signal, admission));
        return { ...proxy, finiteAdmission: admission };
      },
      executeAction: async (actionId, input, context) => {
        if (actionId === 'action.operations.get') throw new Error('Rejected finalize must return before polling');
        const machineId = context.externalActionTarget?.kind === 'machine' ? context.externalActionTarget.machineId : '';
        return await runner.observe({ actionId, scope: { accountId: 'account', machineId },
          execute: async ({ operationAcceptance, signal }) => {
            return projectPreparedFilesystemActionResult(await owner({ actionId, input,
              context: { ...context, runtimeAccountId: 'account', operationAcceptance, signal } }));
          } });
      },
    });
    const abortedPaths: string[] = [];
    const siblingChunkReady = Promise.withResolvers<void>();
    let firstChunkPath: string | undefined;
    let siblingAbortPath: string | undefined;
    let finalizeFailure: { uploadId: string; error: string } | undefined;
    onTestFinished(() => siblingChunkReady.resolve());
    const fetchBoundary = vi.spyOn(globalThis, 'fetch').mockImplementation(async (...args) => {
      const url = new URL(String(args[0]));
      if (url.pathname.endsWith('/abort')) abortedPaths.push(url.pathname);
      if (operation === 'copy' && args[1]?.method === 'PUT') {
        // Keep a sibling in flight so it must abort before it can finalize.
        if (firstChunkPath === undefined) {
          firstChunkPath = url.pathname;
          await siblingChunkReady.promise;
        } else if (url.pathname !== firstChunkPath) {
          siblingAbortPath = url.pathname.replace(/\/chunks\/[^/]+$/, '/abort');
          const signal = args[1].signal;
          siblingChunkReady.resolve();
          if (!signal) throw new Error('Expected the sibling upload to be cancellable');
          signal.throwIfAborted();
          await new Promise<never>((_, reject) => {
            signal.addEventListener('abort', () => reject(signal.reason), { once: true });
          });
        }
      }
      const response = await requestRealHttp(...args);
      if (!url.pathname.endsWith('/finalize') || response.status !== 500) return response;
      const recovery: unknown = await response.clone().json();
      const uploadId = url.pathname.split('/').at(-2);
      if (!uploadId || !recovery || typeof recovery !== 'object' || !('error' in recovery) || typeof recovery.error !== 'string') {
        throw new Error('Expected the finalization reply to include an upload and an error');
      }
      expect(recovery).toMatchObject({ success: false, errorCode: TRANSFER_FINALIZE_RECOVERY_REQUIRED_ERROR_CODE, keepSession: true });
      finalizeFailure = { uploadId, error: recovery.error };
      if (mode === 'recovery') return response;
      await response.body?.cancel();
      return Response.json(mode === 'generic' ? { error: 'Server error' }
        : { ...recovery, keepSession: false }, { status: 500 });
    });
    try {
      await mkdir(join(directory, 'source'));
      const sourcePath = join(directory, 'source', 'payload');
      await writeFile(sourcePath, bytes);
      const result = operation === 'upload'
        ? await client.upload({ targetMachineId: 'destination', rootPath: directory, path: 'received', sourcePath, overwrite: false })
        : await client.copy({ source: { serverId: 'home', machineId: 'source', rootPath: directory, path: 'source' },
          destination: { serverId: 'home', machineId: 'destination', rootPath: directory, path: 'received' },
          overwrite: false, recursive: true });
      if (!finalizeFailure) throw new Error('Expected a typed finalize refusal from the listener');
      const stagedPath = staged.get(finalizeFailure.uploadId);
      if (!stagedPath) throw new Error('Expected the staged path of the failed import');
      if (operation === 'copy' && mode === 'recovery') {
        expect(result).toMatchObject({ success: false, status: 'failed',
          error: 'The copy failed before anything changed at the destination. The original is still there. Try the copy again.',
          errorCode: TRANSFER_FINALIZE_RECOVERY_REQUIRED_ERROR_CODE });
        expect(readActionOutputDiagnostic(result)?.exception?.message).toContain(finalizeFailure.error);
        expect(abortedPaths).toContain(siblingAbortPath);
        expect(abortedPaths).toContain(buildDirectTransferImportSessionEndpointPath(finalizeFailure.uploadId) + '/abort');
        await expect(stat(stagedPath)).rejects.toMatchObject({ code: 'ENOENT' });
        await expect(stat(join(directory, 'received'))).rejects.toMatchObject({ code: 'ENOENT' });
        await expect(readFile(sourcePath)).resolves.toEqual(bytes);
      } else {
        expect(result).toMatchObject(mode === 'recovery'
          ? { success: false, status: 'unknown', errorCode: TRANSFER_FINALIZE_RECOVERY_REQUIRED_ERROR_CODE, error: finalizeFailure.error }
          : { success: false, status: 'unknown', errorCode: 'indeterminate' });
        expect(abortedPaths).toEqual(operation === 'copy' ? [siblingAbortPath] : []);
        if (operation === 'upload') await expect(stat(stagedPath)).resolves.toBeDefined();
      }
    } finally {
      fetchBoundary.mockRestore();
      await lifecycle.stop();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it.each(['upload', 'download', 'copy'] as const)('retains a native tunnel cause for %s', async direction => {
    const rootPath = await mkdtemp(join(tmpdir(), 'happier-transfer-tunnel-cause-'));
    const sourcePath = join(rootPath, 'source.bin');
    const lifecycle = createDirectTransferServerLifecycle({ bindPort: 0, listenerClasses: ['loopback_http'] });
    try {
      await writeFile(sourcePath, Buffer.from([0, 255, 42]));
      const owner = createPreparedFilesystemTransferActionExecutor({ lifecycle, workingDirectory: rootPath,
        accessPolicy: { kind: 'restrictedRoots', roots: [rootPath] } });
      const store = createActionOperationStore();
      let sequence = 0;
      const runner = createActionOperationRunner({ store, generateOperationId: () => `tunnel-${direction}-${++sequence}`,
        resolveAction: actionId => ({ actionId, title: 'File transfer', operation: { version: 1, visibility: 'activity',
          progress: 'reported', presentation: { onStart: 'activity' } } }) });
      const client = createPreparedFilesystemTransferClient({
        openMachineTunnel: async () => { throw new TypeError('private-native-tunnel-message'); },
        executeAction: async (actionId, input, context) => {
          if (actionId === 'action.operations.get') throw new Error('No native copy was admitted');
          return await runner.observe({ actionId, scope: { accountId: 'account', machineId: 'machine' },
            execute: async ({ operationAcceptance, signal }) => projectPreparedFilesystemActionResult(await owner({ actionId, input,
              context: { ...context, runtimeAccountId: 'account', operationAcceptance, signal } })) });
        },
      });
      const target = { serverId: 'home', machineId: 'machine', rootPath, path: sourcePath };
      const result = direction === 'upload' ? await client.upload({ targetMachineId: 'machine', rootPath,
        path: join(rootPath, 'uploaded.bin'), sourcePath, overwrite: false })
        : direction === 'download' ? await client.download({ targetMachineId: 'machine', rootPath, path: sourcePath,
          destinationPath: join(rootPath, 'downloaded.bin'), asZip: false })
        : await client.copy({ source: target, destination: { ...target, path: join(rootPath, 'copied.bin') },
          overwrite: false, recursive: false });
      expect(result).toMatchObject({ success: false });
      expect(readActionOutputDiagnostic(result)?.failureCause).toMatchObject({ errorClass: 'TypeError' });
    } finally { await lifecycle.stop(); await rm(rootPath, { recursive: true, force: true }); }
  });
  it.each(['machine_carrier_unavailable', 'action_forbidden'] as const)('preserves the exact %s refusal before entry copy admission', async errorCode => {
    const client = createPreparedFilesystemTransferClient({
      openMachineTunnel: async () => { throw new Error('No carrier may open after source refusal'); },
      executeAction: async () => ({ ok: false, errorCode, error: errorCode }),
    });
    await expect(client.copy({ source: { serverId: 'home', machineId: 'holder', rootPath: '/deployments', path: 'image.tar' },
      destination: { serverId: 'home', machineId: 'receiver', rootPath: '/deployments', path: 'image.tar' },
      overwrite: false, recursive: false })).resolves.toMatchObject({ success: false, status: 'failed', errorCode });
  });

  it('keeps the typed source refusal when closing the entry-copy carrier fails', async () => {
    const cleanupFailure = Object.assign(new Error('Native tunnel did not stop'), { code: 'EIO' });
    const close = async () => { throw cleanupFailure; };
    const warn = vi.spyOn(logger, 'warnLocalFile').mockImplementation(() => {});
    try {
      const client = createPreparedFilesystemTransferClient({
        openMachineTunnel: async () => ({ localPort: 48123, observedPath: 'direct',
          finiteAdmission: { homeId: 'home', accountId: 'account-one', grantId: 'source-grant' }, close }),
        executeAction: async () => ({ ok: false, errorCode: 'action_forbidden', error: 'action_forbidden' }),
      });
      const result = await client.copy({
        source: { serverId: 'home', machineId: 'holder', rootPath: '/deployments', path: 'image.tar' },
        destination: { serverId: 'home', machineId: 'receiver', rootPath: '/deployments', path: 'image.tar' },
        overwrite: false, recursive: false,
      });
      expect(result).toMatchObject({ success: false, status: 'failed', errorCode: 'action_forbidden' });
      expect(warn).toHaveBeenCalledWith(expect.any(String),
        expect.objectContaining({ phase: 'daemon.filesystem.copy.cleanup.source_carrier', errorCode: 'EIO' }));
    } finally { warn.mockRestore(); }
  });

  it.each([Buffer.from([0, 255]), Buffer.alloc(0)])(
    'refuses a protected upload without carrier context before reading or preparing the source (%j)',
    async bytes => {
      const rootPath = await mkdtemp(join(tmpdir(), 'happier-upload-carrier-required-'));
      const sourcePath = join(rootPath, 'source.bin');
      const close = vi.fn(async () => {});
      const executeAction = vi.fn(async () => ({ ok: false as const, error: 'Unexpected Action request', errorCode: 'action_forbidden' }));
      const client = createPreparedFilesystemTransferClient({
        // @ts-expect-error The native boundary supplies a malformed carrier for this refusal case.
        openMachineTunnel: async () => ({ localPort: 48123, observedPath: 'direct', close }),
        executeAction,
      });
      try {
        await writeFile(sourcePath, bytes);
        await expect(client.upload({ targetMachineId: 'machine', rootPath, sourcePath, path: 'target.bin', overwrite: false }))
          .resolves.toMatchObject({ success: false, status: 'failed', errorCode: 'machine_carrier_unavailable' });
        expect(sourceReadBoundary.stream).not.toHaveBeenCalledWith(sourcePath);
        expect(executeAction).not.toHaveBeenCalled();
        expect(close).toHaveBeenCalledOnce();
      } finally {
        await rm(rootPath, { recursive: true, force: true });
      }
    },
  );

  it('refuses a protected download before requesting bytes from an unadmitted carrier', async () => {
    const rootPath = await mkdtemp(join(tmpdir(), 'happier-transfer-carrier-required-'));
    const destinationPath = join(rootPath, 'downloaded.bin');
    const expiresAt = Date.now() + 60_000;
    const closeTunnel = vi.fn(async () => {});
    const fetchBoundary = vi.spyOn(globalThis, 'fetch').mockImplementation(async (request) => {
      if (String(request).endsWith('/complete')) return Response.json({ success: true });
      return Response.json({ error: 'Unexpected byte request' }, { status: 403 });
    });
    try {
      const client = createPreparedFilesystemTransferClient({
        // @ts-expect-error The native boundary supplies a malformed carrier for this refusal case.
        openMachineTunnel: async () => ({ localPort: 48123, observedPath: 'direct', close: closeTunnel }),
        executeAction: async () => ({ ok: true, result: {
          success: true, status: 'accepted', operationId: 'protected-download', destinationId: 'destination',
          prepared: { transferId: 'transfer', name: 'file.bin', sizeBytes: 1, manifestHash: `sha256:${'a'.repeat(64)}`, expiresAt,
            endpointCandidates: [{ kind: 'http', url: 'http://127.0.0.1:48123/machine-transfers/direct/transfer', expiresAt }] },
        } }),
      });
      const result = await client.download({ targetMachineId: 'machine', rootPath, path: 'file.bin',
        destinationPath, destinationId: 'destination', asZip: false });
      expect.soft(result).toMatchObject({ success: false, status: 'failed', errorCode: 'machine_carrier_unavailable' });
      expect(fetchBoundary.mock.calls.map(([request]) => new URL(String(request)).pathname)).toEqual([
        '/machine-transfers/direct/transfer/complete',
      ]);
      expect(closeTunnel).toHaveBeenCalledOnce();
      await expect(readFile(destinationPath)).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      fetchBoundary.mockRestore();
      await rm(rootPath, { recursive: true, force: true });
    }
  });
  it('overlaps prepare RPC with openMachineTunnel and closes the tunnel cleanly when prepare returns an approval request', async () => {
    let resolvePrepare!: (value: { ok: true; result: unknown }) => void;
    let resolveTunnel!: (value: Awaited<ReturnType<Parameters<typeof createPreparedFilesystemTransferClient>[0]['openMachineTunnel']>>) => void;
    const closeTunnel = vi.fn(async () => undefined);
    let prepareStarted = false;
    let tunnelStarted = false;
    const client = createPreparedFilesystemTransferClient({
      openMachineTunnel: async () => {
        tunnelStarted = true;
        return await new Promise(resolve => { resolveTunnel = resolve; });
      },
      executeAction: async () => {
        prepareStarted = true;
        return await new Promise(resolve => { resolvePrepare = resolve; });
      },
    });
    const pending = client.download({
      targetMachineId: 'machine-1',
      rootPath: '/repo',
      path: 'file.bin',
      destinationPath: '/tmp/out.bin',
      asZip: false,
    });
    await Promise.resolve();
    expect(prepareStarted).toBe(true);
    expect(tunnelStarted).toBe(true);
    resolveTunnel({ localPort: 48123, observedPath: 'direct',
      finiteAdmission: { homeId: 'home', accountId: 'account-one', grantId: 'approval-grant' }, close: closeTunnel });
    resolvePrepare({
      ok: true,
      result: {
        kind: 'approval_request_created',
        artifactId: 'approval-1',
        actionId: 'daemon.filesystem.download',
      },
    });
    await expect(pending).resolves.toMatchObject({ kind: 'approval_request_created', artifactId: 'approval-1' });
    expect(closeTunnel).toHaveBeenCalledTimes(1);
  });
  it('retains the original operation identity through native entry capture and binary export', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'happier-native-entry-export-'));
    const sourcePath = join(directory, 'source.bin');
    const bytes = Buffer.from([0, 255, 128, 42]);
    await writeFile(sourcePath, bytes);
    const expectation = await observeWorkspaceSyncEntryAtRoot({ rootPath: directory, relativePath: 'source.bin' });
    const platformDescriptor = Object.getOwnPropertyDescriptor(process, 'platform');
    if (!platformDescriptor) throw new Error('Expected the OS platform boundary');
    const originalSpawn = nativeProcessBoundary.spawn.getMockImplementation();
    const operationId = 'original-entry-export';
    let capturedPath: string | undefined;
    const lifecycle = createDirectTransferServerLifecycle({ bindPort: 0, listenerClasses: ['loopback_http'] });
    // Replace only the packaged native process/OS boundaries. The decoder requires
    // operationId (workspaceconfined.go); capture, schemas, export and publication stay real.
    nativeProcessBoundary.spawn.mockImplementation((_executable: string, args: readonly string[]) => {
      const child = new ChildProcess();
      const stdin = child.stdin = new PassThrough();
      const stdout = child.stdout = new PassThrough();
      const stderr = child.stderr = new PassThrough();
      vi.spyOn(child, 'kill').mockReturnValue(true);
      let buffered = '';
      let request: Record<string, unknown> | undefined;
      const finish = (result: Record<string, unknown>) => {
        stdout.end(`${JSON.stringify({ v: 1, t: 'workspace-confined-result', ...result })}\n`);
        stderr.end();
        queueMicrotask(() => child.emit('close', 0, null));
      };
      stdin.on('data', (chunk: Buffer) => {
        buffered += chunk.toString('utf8');
        while (buffered.includes('\n')) {
          const newline = buffered.indexOf('\n');
          const record = JSON.parse(buffered.slice(0, newline)) as Record<string, unknown>;
          buffered = buffered.slice(newline + 1);
          if (!request) {
            request = record;
            if (args[0] === 'workspace-confined-capture'
              && (typeof record.operationId !== 'string' || !/^[A-Za-z0-9_-]+$/u.test(record.operationId))) {
              finish({ status: 'error', code: 'workspace_root_unsafe', message: 'invalid operationId' });
            } else stdout.write('{"v":1,"t":"workspace-confined-prepared"}\n');
          } else if (record.decision === 'commit') {
            if (args[0] === 'workspace-confined-observe') finish({ status: 'observed', expectation });
            else if (args[0] === 'workspace-confined-capture') {
              if (typeof request.captureDirectory !== 'string' || typeof request.operationId !== 'string'
                || typeof request.rootPath !== 'string' || typeof request.relativePath !== 'string') {
                child.emit('error', new Error('Invalid native capture request')); return;
              }
              capturedPath = join(request.captureDirectory, request.operationId);
              void copyFile(join(request.rootPath, request.relativePath), capturedPath).then(() => finish({ status: 'captured', expectation,
                materialPath: capturedPath }), error => child.emit('error', error));
            } else child.emit('error', new Error(`Unexpected native command: ${args[0]}`));
          }
        }
      });
      return child;
    });
    Object.defineProperty(process, 'platform', { ...platformDescriptor,
      value: platformDescriptor.value === 'linux' ? 'darwin' : platformDescriptor.value });
    try {
      const exported = await prepareWorkspaceEntryExport({ lifecycle, rootPath: directory, path: sourcePath, operationId,
        accessPolicy: { kind: 'restrictedRoots', roots: [directory] },
        filesystemScope: { rootPath: directory, requesterAccountId: 'account-one' }, assertCurrentAuthority: async () => {} });
      expect(exported.entryTree).toMatchObject({ operationId, expectation });
      expect(exported.prepared.transferId).toBe(operationId);
      expect(capturedPath).toBeDefined();
      expect(basename(capturedPath!)).toBe(operationId);
      await expect(readFile(capturedPath!)).resolves.toEqual(bytes);
    } finally {
      Object.defineProperty(process, 'platform', platformDescriptor);
      if (originalSpawn) nativeProcessBoundary.spawn.mockImplementation(originalSpawn);
      await lifecycle.stop();
      await rm(directory, { recursive: true, force: true });
    }
  });
  it.each(['matching', 'wrong_source', 'wrong_size', 'wrong_hash', 'cancel_after_chunk'] as const)('drives a previously admitted copy receipt exactly once and preserves %s custody', async mode => {
    const rootPath = await mkdtemp(join(tmpdir(), 'happier-admitted-copy-'));
    const reservation = createServer();
    await new Promise<void>(resolve => reservation.listen(0, '127.0.0.1', resolve));
    const address = reservation.address();
    if (!address || typeof address === 'string') throw new Error('Expected a loopback port');
    await new Promise<void>((resolve, reject) => reservation.close(error => error ? reject(error) : resolve()));
    const lifecycle = createDirectTransferServerLifecycle({ bindPort: address.port, listenerClasses: ['loopback_http'] });
    const owner = createPreparedFilesystemTransferActionExecutor({ lifecycle, workingDirectory: rootPath,
      accessPolicy: { kind: 'restrictedRoots', roots: [rootPath] } });
    const store = createActionOperationStore();
    const runner = createActionOperationRunner({ store, generateOperationId: () => 'admitted-copy',
      resolveAction: actionId => ({ actionId, title: 'Copy', operation: { version: 1, visibility: 'activity', progress: 'reported', presentation: { onStart: 'activity' } } }) });
    const scope = { accountId: 'account-one', machineId: 'destination' };
    const sourcePath = join(rootPath, 'actual-source');
    const payload = Buffer.from([0, 255, 128, 10]);
    const source = { kind: 'file' as const, sourceId: 'captured-source', sizeBytes: payload.length,
      sha256: createHash('sha256').update(payload).digest('hex'), serverId: 'home', machineId: 'source', rootPath, path: 'actual-source' };
    const executeAction = vi.fn(async () => { throw new Error('Copy admission was repeated'); });
    const admission = { homeId: 'home', accountId: scope.accountId, grantId: 'admitted-copy-grant' };
    const openMachineTunnel = vi.fn(async () => {
      const proxy = await startAdmittedTransferTcpProxy(() => lifecycle.resolveFiniteTransferApplicationTarget(
        admission.grantId, new AbortController().signal, admission));
      return { ...proxy, finiteAdmission: admission };
    });
    const client = createPreparedFilesystemTransferClient({ executeAction, openMachineTunnel });
    const cancellation = new AbortController();
    const nativeFetch = globalThis.fetch;
    const fetchBoundary = vi.spyOn(globalThis, 'fetch').mockImplementation(async (...args) => {
      const response = await nativeFetch(...args);
      if (mode === 'cancel_after_chunk' && String(args[0]).endsWith('/chunks/0')) cancellation.abort();
      return response;
    });
    try {
      await writeFile(sourcePath, payload);
      const result = await runner.observe({ actionId: 'daemon.filesystem.copy', scope,
        execute: async context => projectPreparedFilesystemActionResult(await owner({ actionId: 'daemon.filesystem.copy',
          input: { kind: 'prepared_transfer', source, destination: { serverId: 'home', machineId: 'destination', rootPath, path: 'copied' }, overwrite: false, recursive: false },
          context: { ...context, runtimeAccountId: scope.accountId, serverId: 'home',
            externalActionTarget: { kind: 'machine', machineId: 'destination' } } })) });
      if (!result.ok) throw new Error(result.error);
      const receipt = FilesystemUploadOutputSchema.parse(result.result);
      if (!receipt.success || receipt.status !== 'accepted') throw new Error('Expected active copy admission');
      const transferred = await client.upload({ targetMachineId: 'destination', serverId: 'home', rootPath, path: 'copied', sourcePath,
        source: mode === 'wrong_hash' ? { ...source, sha256: 'f'.repeat(64) } : source, overwrite: false, signal: cancellation.signal,
        preparedAdmission: mode === 'wrong_source' ? { ...receipt, sourceId: 'another-source' }
          : mode === 'wrong_size' ? { ...receipt, prepared: { ...receipt.prepared, expectedSizeBytes: payload.length + 1 } } : receipt });
      expect(executeAction).not.toHaveBeenCalled();
      if (mode === 'matching') {
        expect(transferred).toMatchObject({ success: true, status: 'completed', sourceId: source.sourceId });
        expect(await readFile(join(rootPath, 'copied'))).toEqual(payload);
      } else if (mode === 'cancel_after_chunk') {
        expect(transferred).toMatchObject({ success: false, status: 'cancelled' });
        expect(await lifecycle.activity.read()).toMatchObject({ items: [] });
        expect(fetchBoundary.mock.calls.some(([url]) => String(url).endsWith('/abort'))).toBe(true);
        await expect(readFile(join(rootPath, 'copied'))).rejects.toMatchObject({ code: 'ENOENT' });
      } else {
        expect(transferred).toMatchObject({ success: false, status: 'unknown', errorCode: 'indeterminate' });
        expect(fetchBoundary).not.toHaveBeenCalled();
        await expect(readFile(join(rootPath, 'copied'))).rejects.toMatchObject({ code: 'ENOENT' });
      }
    } finally { fetchBoundary.mockRestore(); await lifecycle.stop(); await rm(rootPath, { recursive: true, force: true }); }
  });
  it('retains an already admitted copy as unknown when source admission fails before its import capability can be reached', async () => {
    const client = createPreparedFilesystemTransferClient({ openMachineTunnel: async () => { throw new Error('Unexpected carrier'); },
      executeAction: async () => ({ ok: false, errorCode: 'source_unavailable', error: 'Source admission refused' }) });
    const result = await client.copy({ source: { kind: 'file', serverId: 'source', machineId: 'source', rootPath: '/source', path: 'binary',
      sourceId: 'captured', sizeBytes: 4, sha256: 'a'.repeat(64) }, destination: { serverId: 'destination', machineId: 'destination', rootPath: '/destination', path: 'binary' },
      overwrite: false, recursive: false, preparedAdmission: { success: true, status: 'accepted', operationId: 'already-admitted', sourceId: 'captured',
        prepared: { uploadId: 'opaque', destDisplayPath: '/destination/binary', expectedSizeBytes: 4, chunkSizeBytes: 4,
          recipientPublicKeyBase64: Buffer.alloc(32).toString('base64'), expiresAt: Date.now() + 1000, endpointCandidates: [] } } });
    expect(result).toMatchObject({ success: false, status: 'unknown', errorCode: 'indeterminate' });
  });
  it('refuses a public entry descriptor without its original export capability before preparing another source', async () => {
    const executeAction = vi.fn(async () => { throw new Error('A replacement source was prepared'); });
    const openMachineTunnel = vi.fn(async () => { throw new Error('A replacement carrier was opened'); });
    const client = createPreparedFilesystemTransferClient({ executeAction, openMachineTunnel });
    await expect(client.copy({ source: { kind: 'entry_tree', serverId: 'home', machineId: 'source', rootPath: '/source', path: 'tree',
      sourceId: 'owned-source', sizeBytes: 1, sha256: 'a'.repeat(64), entryTree: { operationId: 'original-export',
        expectation: { kind: 'directory', fingerprint: 'b'.repeat(64) }, blobs: [] } },
      destination: { serverId: 'home', machineId: 'destination', rootPath: '/destination', path: 'tree' }, overwrite: false, recursive: true }))
      .resolves.toMatchObject({ success: false, status: 'failed', errorCode: 'filesystem_transfer_custody_required' });
    expect(executeAction).not.toHaveBeenCalled(); expect(openMachineTunnel).not.toHaveBeenCalled();
  });
  it.each(['file', 'entry_tree', 'native_entry_tree', 'cancel_entry_tree'] as const)(
    'copies actual %s custody between qualified Machines using finite manifests', async kind => {
    const isTree = kind !== 'file';
    const isLarge = kind === 'entry_tree' || kind === 'native_entry_tree';
    const cancellation = new AbortController();
    const inMemoryBudget = 128 * 1024;
    captureBoundary.written.mockClear();
    const directory = await mkdtemp(join(tmpdir(), 'happier-cross-copy-'));
    const sourceRoot = join(directory, 'source');
    const destinationRoot = join(directory, 'destination');
    await Promise.all([mkdir(sourceRoot), mkdir(destinationRoot)]);
    const reservation = createServer();
    await new Promise<void>(resolve => reservation.listen(0, '127.0.0.1', resolve));
    const address = reservation.address();
    if (!address || typeof address === 'string') throw new Error('Expected a loopback port');
    await new Promise<void>((resolve, reject) => reservation.close(error => error ? reject(error) : resolve()));
    const lifecycle = createDirectTransferServerLifecycle({ bindPort: address.port, listenerClasses: ['loopback_http'] });
    const owner = createPreparedFilesystemTransferActionExecutor({ lifecycle, workingDirectory: directory,
      accessPolicy: { kind: 'restrictedRoots', roots: [sourceRoot, destinationRoot] } });
    const store = createActionOperationStore();
    let nativeChannel: ReturnType<typeof createFilesystemEffectChannel> | undefined;
    let nativeFilesystem: ReturnType<typeof createFilesystemEffectTransferAdapter> | undefined;
    let sequence = 0;
    const runner = createActionOperationRunner({ store, generateOperationId: () => `copy-operation-${++sequence}`,
      resolveAction: actionId => ({ actionId, title: 'File transfer', operation: { version: 1, visibility: 'activity',
        progress: 'reported', presentation: { onStart: 'activity' } } }) });
    const client = createPreparedFilesystemTransferClient({
      openMachineTunnel: async ({ targetMachineId }) => {
        const admission = { homeId: 'home-one', accountId: 'account-one', grantId: `${targetMachineId}-copy` };
        const proxy = await startAdmittedTransferTcpProxy(() => lifecycle.resolveFiniteTransferApplicationTarget(admission.grantId, new AbortController().signal, admission));
        return { ...proxy, finiteAdmission: admission };
      },
      executeAction: async (actionId, input, context) => {
        if (actionId === 'action.operations.get') return { ok: true, result: await createActionOperationRpcHandlers({ store, runner,
          machineId: context.externalActionTarget?.kind === 'machine' ? context.externalActionTarget.machineId : '', resolveAccountId: async () => 'account-one' }).get({ operationId: 'operationId' in Object(input) ? (input as { operationId: string }).operationId : '', waitForTerminal: true }) };
        return await runner.observe({ actionId,
        scope: { accountId: 'account-one', machineId: context.externalActionTarget?.kind === 'machine' ? context.externalActionTarget.machineId : '' },
        execute: async ({ operationAcceptance, signal }) => projectPreparedFilesystemActionResult(await owner({ actionId, input,
          context: { ...context, runtimeAccountId: 'account-one', operationAcceptance, signal },
          ...(actionId === 'daemon.filesystem.download' && nativeFilesystem ? { nativeFilesystem } : {}) })) }); },
    });
    const downloadManifests: unknown[] = [];
    let manifestSize: number | undefined;
    const entryManifestOpen = `${buildDirectPeerTransferEndpointPath('copy-operation-1')}/open`;
    const fetchBoundary = vi.spyOn(globalThis, 'fetch').mockImplementation(async (...args) => {
      const response = await requestRealHttp(...args);
      if (response.ok && String(args[0]).endsWith('/open')) {
        downloadManifests.push(await response.clone().json());
        if (isTree && new URL(String(args[0])).pathname === entryManifestOpen) {
          const manifestPath = captureBoundary.written.mock.lastCall?.[0];
          if (manifestPath) manifestSize = (await stat(manifestPath)).size;
          if (kind === 'cancel_entry_tree') cancellation.abort();
        }
      }
      return response;
    });
    const fixtureFinished = Promise.withResolvers<void>();
    onTestFinished(async () => {
      cancellation.abort();
      await fixtureFinished.promise;
      fetchBoundary.mockRestore();
      vi.unstubAllEnvs();
    });
    try {
      // Use the supported buffer setting so the fixture needs many real files
      // but does not need unusually long paths to exceed the buffer budget.
      if (isLarge) vi.stubEnv('HAPPIER_FILES_READ_MAX_BYTES', String(inMemoryBudget));
      if (kind === 'native_entry_tree') {
        // Only the OS process pipes are substituted. The native entry exporter,
        // protocol, file reads and disposal all run through their real owners.
        const stdin = new PassThrough();
        const stdout = new PassThrough();
        const running = runFilesystemEffectInternal(stdin, stdout).catch(error => {
          stdout.destroy(error instanceof Error ? error : new Error(String(error)));
          throw error;
        });
        void running.catch(() => undefined);
        nativeChannel = createFilesystemEffectChannel({ input: stdin, output: stdout, dispose: () => running });
        await initializeFilesystemEffectChannel(nativeChannel, { workingDirectory: sourceRoot,
          accessPolicy: { kind: 'restrictedRoots', roots: [sourceRoot] } });
        nativeFilesystem = createFilesystemEffectTransferAdapter(nativeChannel);
      }
      const bytes = Buffer.from([0, 255, 128, 42]);
      await writeFile(join(sourceRoot, 'source.dat'), bytes);
      await mkdir(join(sourceRoot, 'tree'));
      for (const name of ['.git', 'node_modules', '.hidden', '~']) {
        await mkdir(join(sourceRoot, 'tree', name)); await writeFile(join(sourceRoot, 'tree', name, 'literal.bin'), bytes);
      }
      await symlink('~/literal.bin', join(sourceRoot, 'tree', 'literal-link'));
      const names = isLarge ? Array.from({ length: 3_000 }, (_, index) => `file-${String(index).padStart(4, '0')}.bin`) : [];
      if (isLarge) {
        const bulkSource = join(sourceRoot, 'tree', 'bulk');
        await mkdir(bulkSource);
        // Keep the large entry count. The literal files above exercise binary data.
        for (const name of names) await writeFile(join(bulkSource, name), '');
      }
      const source: FilesystemPreparedCopyInput['source'] | FilesystemTargetCopyInput['source'] = kind === 'file' ? { kind: 'file', serverId: 'home-one', machineId: 'machine-source', rootPath: sourceRoot,
        path: 'source.dat', sourceId: 'copy-source', sizeBytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') }
        : { serverId: 'home-one', machineId: 'machine-source', rootPath: sourceRoot, path: 'tree' };
      const copied = await client.copy({ source,
        destination: { serverId: 'home-one', machineId: 'machine-destination', rootPath: destinationRoot, path: kind === 'file' ? 'copied.dat' : 'tree' }, overwrite: false, recursive: isTree,
        signal: cancellation.signal });
      if (kind === 'cancel_entry_tree') {
        expect(copied).toMatchObject({ success: false, status: 'cancelled' });
        await expect(stat(join(destinationRoot, 'tree'))).rejects.toMatchObject({ code: 'ENOENT' });
      } else {
        expect(copied, JSON.stringify(copied)).toMatchObject(kind === 'file'
          ? { success: true, status: 'completed', sourceId: 'copy-source', sizeBytes: bytes.length }
          : { success: true, status: 'completed', expectation: { kind: 'directory' } });
      }
      expect(downloadManifests.length).toBeGreaterThan(0);
      for (const manifest of downloadManifests) {
        expect(manifest).toHaveProperty('encryptedDataKeyEnvelopeBase64', expect.any(String));
      }
      if (kind === 'file') expect(await readFile(join(destinationRoot, 'copied.dat'))).toEqual(bytes);
      else if (kind !== 'cancel_entry_tree') {
        for (const name of ['.git', 'node_modules', '.hidden', '~']) expect(await readFile(join(destinationRoot, 'tree', name, 'literal.bin'))).toEqual(bytes);
        expect(await readlink(join(destinationRoot, 'tree', 'literal-link'))).toBe('~/literal.bin');
        expect((await readdir(join(destinationRoot, 'tree', 'bulk'))).sort()).toEqual(names);
      }
      if (isTree) {
        expect(captureBoundary.written).toHaveBeenCalledOnce();
        if (isLarge) expect(manifestSize).toBeGreaterThan(inMemoryBudget);
        const manifestPath = captureBoundary.written.mock.lastCall![0];
        await vi.waitFor(async () => {
          await expect(stat(manifestPath)).rejects.toMatchObject({ code: 'ENOENT' });
        });
      }
      if (kind !== 'cancel_entry_tree') {
        await new Promise<void>(resolve => setImmediate(resolve));
        expect(store.get({ accountId: 'account-one', machineId: 'machine-destination' }, 'copy-operation-2')).toMatchObject({
          state: 'succeeded', actionId: 'daemon.filesystem.copy' });
      }
    } finally {
      try { await lifecycle.stop(); }
      finally {
        try { await nativeChannel?.dispose(); }
        finally {
          try { await rm(directory, { recursive: true, force: true }); }
          finally { fixtureFinished.resolve(); }
        }
      }
    }
  });
  it('preserves deferred approval after carrier admission without requesting bytes', async () => {
    const rootPath = await mkdtemp(join(tmpdir(), 'happier-file-approval-'));
    const approval = { kind: 'approval_request_created' as const, artifactId: 'approval-one', actionId: 'daemon.filesystem.upload' };
    const close = vi.fn(async () => {});
    const openMachineTunnel = vi.fn(async () => ({ localPort: 48123, observedPath: 'direct' as const,
      finiteAdmission: { homeId: 'home', accountId: 'account-one', grantId: 'approval-grant' }, close }));
    const fetchBoundary = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => { throw new Error('Bytes requested before approval'); });
    const client = createPreparedFilesystemTransferClient({ openMachineTunnel,
      // The signed Action transport is the network boundary.
      executeAction: async () => ({ ok: true, result: approval }),
    });
    const sourceName = process.platform === 'win32' ? 'source file.dat' : ' source\n.dat ';
    try {
      await writeFile(join(rootPath, sourceName), Buffer.from([0, 255]));
      await expect(client.upload({ targetMachineId: 'machine-one', rootPath, path: ' remote\n.dat ',
        sourcePath: join(rootPath, sourceName), overwrite: false })).resolves.toEqual(approval);
      expect(fetchBoundary).not.toHaveBeenCalled();
      expect(close).toHaveBeenCalledOnce();
    } finally { fetchBoundary.mockRestore(); await rm(rootPath, { recursive: true, force: true }); }
  });
  it.each([false, true])('moves binary files through finite prepared imports and exports (lost finalize: %s)', async lostFinalizeResponse => {
    const rootPath = await mkdtemp(join(tmpdir(), 'happier-headless-files-'));
    const reservation = createServer();
    await new Promise<void>((resolve, reject) => { reservation.once('error', reject); reservation.listen(0, '127.0.0.1', resolve); });
    const address = reservation.address();
    if (!address || typeof address === 'string') throw new Error('Expected a loopback port');
    const port = address.port;
    await new Promise<void>((resolve, reject) => reservation.close(error => error ? reject(error) : resolve()));
    const lifecycle = createDirectTransferServerLifecycle({ bindPort: port, listenerClasses: ['loopback_http'] });
    const execute = createPreparedFilesystemTransferActionExecutor({ lifecycle, workingDirectory: rootPath,
      accessPolicy: { kind: 'restrictedRoots', roots: [rootPath] } });
    const store = createActionOperationStore();
    let sequence = 0;
    const scope = { accountId: 'account-one', machineId: 'target-machine' };
    const admission = { homeId: 'home', accountId: scope.accountId, grantId: 'file-transfer-grant' };
    const runner = createActionOperationRunner({ store, generateOperationId: () => `operation-${++sequence}`,
      resolveAction: actionId => ({ actionId, title: 'File transfer', operation: { version: 1, visibility: 'activity',
        progress: 'reported', presentation: { onStart: 'activity' } } }) });
    // Native tunnel establishment is the transport boundary. The test uses its
    // actual loopback HTTP listener; the production opener verifies machine/1.
    const client = createPreparedFilesystemTransferClient({
      openMachineTunnel: async () => {
        const proxy = await startAdmittedTransferTcpProxy(() => lifecycle.resolveFiniteTransferApplicationTarget(admission.grantId, new AbortController().signal, admission));
        return { ...proxy, finiteAdmission: admission };
      },
      executeAction: async (actionId, input, context) => {
        if (actionId === 'action.operations.get') throw new Error('No tree copy in this fixture');
        return await runner.observe({ actionId, scope,
        execute: async ({ operationAcceptance, signal }) => projectPreparedFilesystemActionResult(await execute({ actionId, input,
          context: { ...context, runtimeAccountId: scope.accountId, operationAcceptance, signal } })) }); },
    });
    const payload = Buffer.from([0, 255, 128, 10, 13, 200]);
    const sourceName = process.platform === 'win32' ? 'local source.dat' : ' local-source\n.dat ';
    const remoteName = process.platform === 'win32' ? 'remote file.dat' : ' remote\n.dat ';
    const destinationName = process.platform === 'win32' ? 'local destination.dat' : ' local-destination\n.dat ';
    const nativeFetch = globalThis.fetch;
    let downloadManifest: unknown;
    const fetchBoundary = vi.spyOn(globalThis, 'fetch').mockImplementation(async (...args) => {
      const response = await nativeFetch(...args);
      if (response.ok && String(args[0]).endsWith('/open')) downloadManifest = await response.clone().json();
      if (lostFinalizeResponse && String(args[0]).endsWith('/finalize')) {
        await response.body?.cancel();
        throw new TypeError('Connection lost after committed finalize');
      }
      if (response.ok && /\/(?:chunks\/\d+|finalize|complete)$/.test(String(args[0]))
        && ['PUT', 'POST'].includes(args[1]?.method ?? '')) {
        const body = await response.json() as { finalized?: object };
        if (String(args[0]).endsWith('/finalize')) body.finalized = { ...body.finalized, futureFileField: true };
        return Response.json({ ...body, futureReceiptField: true }, { status: response.status });
      }
      return response;
    });
    try {
      await writeFile(join(rootPath, sourceName), payload);
      const upload = await client.upload({ targetMachineId: scope.machineId, rootPath, path: remoteName,
        sourcePath: join(rootPath, sourceName), source: { sourceId: 'actual-cli-source', sizeBytes: payload.length,
          sha256: createHash('sha256').update(payload).digest('hex') }, overwrite: false });
      expect(upload).toMatchObject(lostFinalizeResponse
        ? { success: false, status: 'unknown', errorCode: 'indeterminate' }
        : { success: true, status: 'completed', sourceId: 'actual-cli-source', sizeBytes: payload.length });
      if (lostFinalizeResponse) expect(readActionOutputDiagnostic(upload)?.failureCause).toMatchObject({ errorClass: 'TypeError' });
      expect(await readFile(join(rootPath, remoteName))).toEqual(payload);
      const download = await client.download({ targetMachineId: scope.machineId, rootPath, path: remoteName,
        destinationPath: join(rootPath, destinationName), destinationId: 'actual-cli-destination', asZip: false });
      expect(download).toMatchObject({ success: true, status: 'completed', destinationId: 'actual-cli-destination', sizeBytes: payload.length });
      expect(downloadManifest).toHaveProperty('encryptedDataKeyEnvelopeBase64', expect.any(String));
      expect(await readFile(join(rootPath, destinationName))).toEqual(payload);
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(store.get(scope, 'operation-1')).toMatchObject({ state: 'succeeded' });
      expect(store.get(scope, 'operation-2')).toMatchObject({ state: 'succeeded' });
    } finally { fetchBoundary.mockRestore(); await lifecycle.stop(); await rm(rootPath, { recursive: true, force: true }); }
  });
});
