import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { z } from 'zod/mini';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { PreparedTransferRpcResponseV1Schema, type PreparedTransferRpcRequestV1 } from '@happier-dev/protocol/machines/transfer/preparedTransferRpcV1';
import { createFiniteTransferRecipient, createTransferManifestHash, openFiniteTransfer, startFiniteTransfer } from '@happier-dev/transfers/node';
import { TransferSessionStore } from '@happier-dev/transfers/node';
import type { RpcHandler, RpcHandlerRegistrar } from '@/api/rpc/types';
import { configuration } from '@/configuration';
import { registerTransferUploadRpcHandlers } from '@/transfers/rpc/registerTransferUploadRpcHandlers';
import { registerTransferDownloadRpcHandlers } from '@/transfers/rpc/registerTransferDownloadRpcHandlers';
import { acquireDeploymentRestoreUpload } from '@/transfers/targets/deploymentRestoreUpload';
import { createDirectTransferServerLifecycle } from '@/machines/transfer/directTransferServerLifecycle';
import { prepareWorkspaceFileExport } from '@/machines/transfer/prepareWorkspaceFileExport';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { authorizeMachineRpcRequest } from './machineRpcAuthorization';
import { registerMachineRpcHandlers } from './rpcHandlers';
import { createPreparedFilesystemTransferClient } from '@/machines/transfer/preparedFilesystemTransferClient';
import { createPreparedFilesystemTransferActionExecutor, projectPreparedFilesystemActionResult } from '@/machines/transfer/createPreparedFilesystemTransferActionExecutor';
import { executeActionOperationActionV1 } from '@happier-dev/protocol/actions/executor/actionOperationActions';
import { ActionOperationActionInputSchemasV1 } from '@happier-dev/protocol/actions/specs/actionOperations';
import { createActionOperationRpcHandlers } from '@/daemon/actionOperations/actionOperationRpcHandlers';
import { createActionOperationRunner } from '@/daemon/actionOperations/actionOperationRunner';
import { createActionOperationStore } from '@/daemon/actionOperations/actionOperationStore';

it('binds a finite routed manifest to the admitted prepared operation and requester', async () => {
  const lifecycle = createDirectTransferServerLifecycle({ bindPort: 0, listenerClasses: ['loopback_http'] });
  const { registration, call: callPrepared } = registerPreparedFilesystemRpc(lifecycle);
  try {
    const bytes = Buffer.from([0, 3, 5, 255]);
    const operationId = 'prepared-operation';
    const publication = await lifecycle.publishTransferWhenReady({ transferId: operationId, payload: bytes });
    const recipient = await createFiniteTransferRecipient();
    let accountId = 'admitted-account';
    const request = { authorizationToken: publication.transferToken };
    const basePath = new URL(publication.endpointCandidates[0]!.url).pathname;
    const call = async (method: string, suffix: string, httpMethod: 'GET' | 'POST', recipientPublicKeyBase64?: string) =>
      PreparedTransferRpcResponseV1Schema.parse(await callPrepared(accountId, method, {
        ...request, path: `${basePath}/${suffix}`, httpMethod, ...(recipientPublicKeyBase64 ? { recipientPublicKeyBase64 } : {}),
      }));
    const start = await call(RPC_METHODS.DAEMON_TRANSFER_DOWNLOAD_INIT, 'open', 'POST', recipient.recipientPublicKeyBase64);
    expect(start.status).toBe(200);
    const manifest = JSON.parse(start.body);
    const context = { homeId: preparedHomeId, accountId, grantId: operationId, transferId: operationId, direction: 'download' } as const;
    const reader = await openFiniteTransfer({ context, manifest, recipient });
    await expect(openFiniteTransfer({ context: { ...context, grantId: 'misbound-operation' }, manifest, recipient })).rejects.toThrow();
    const chunk = await call(RPC_METHODS.DAEMON_TRANSFER_DOWNLOAD_CHUNK, 'chunks/0', 'GET');
    expect(chunk.status).toBe(200);
    expect(Buffer.from(await reader.openChunk(0, JSON.parse(chunk.body).payloadBase64))).toEqual(bytes);
    accountId = 'another-account';
    expect((await call(RPC_METHODS.DAEMON_TRANSFER_DOWNLOAD_CHUNK, 'chunks/0', 'GET')).status).toBe(401);
  } finally {
    await registration.dispose();
    await lifecycle.stop();
  }
});

it('keeps restore upload custody and raw downloads when the prepared carrier registers the same phase methods', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'happier-raw-prepared-rpc-seam-'));
  const store = new TransferSessionStore({ ttlMs: configuration.filesTransferSessionTtlMs });
  const lifecycle = createDirectTransferServerLifecycle({ bindPort: 0, listenerClasses: ['loopback_http'] });
  const manager = new RpcHandlerManager({ scopePrefix: 'machine', encryptionMode: 'plain', logger() {} });
  const rawTransferHandlers = new Map<string, RpcHandler<unknown, unknown>>();
  const registrar: RpcHandlerRegistrar = { registerHandler(method, handler) {
    rawTransferHandlers.set(method, handler as RpcHandler<unknown, unknown>);
    manager.registerHandler(method, handler);
  } };
  // This host-owned registration fixes the requester before the classic upload;
  // transfer storage, completion and the full Machine registration stay real.
  registerTransferUploadRpcHandlers(registrar, { workingDirectory: directory, store, requesterAccountId: 'account' });
  registerTransferDownloadRpcHandlers(registrar, { workingDirectory: directory, store });
  const registration = registerMachineRpcHandlers({ rpcHandlerManager: manager, handlers: {
    spawnSession: async () => ({ type: 'error', errorCode: 'UNEXPECTED', errorMessage: 'Unavailable in transfer test' }),
    stopSession: async () => true, requestShutdown() {},
    preparedMachineTransfer: { request: lifecycle.requestPreparedTransfer, rawTransferHandlers },
  } });
  try {
    const bytes = Buffer.from([0, 255, 128, 10]);
    const opened: unknown = await manager.invokeLocal(RPC_METHODS.DAEMON_TRANSFER_UPLOAD_INIT,
      { t: 'deployment_restore_upload_v1', environmentId: 'environment', sizeBytes: bytes.length });
    if (!opened || typeof opened !== 'object' || !('uploadId' in opened) || typeof opened.uploadId !== 'string') throw new Error('Restore upload was not opened');
    await expect(manager.invokeLocal(RPC_METHODS.DAEMON_TRANSFER_UPLOAD_CHUNK, { uploadId: opened.uploadId, index: 0,
      contentBase64: bytes.toString('base64') }))
      .resolves.toEqual({ success: true });
    await expect(manager.invokeLocal(RPC_METHODS.DAEMON_TRANSFER_UPLOAD_FINALIZE, { uploadId: opened.uploadId }))
      .resolves.toMatchObject({ success: true, transferId: opened.uploadId, sizeBytes: bytes.length });
    expect(acquireDeploymentRestoreUpload(store, { transferId: opened.uploadId, accountId: 'other', environmentId: 'environment' })).toBeNull();
    const admitted = acquireDeploymentRestoreUpload(store, { transferId: opened.uploadId, accountId: 'account', environmentId: 'environment' });
    if (!admitted) throw new Error('Completed restore source was not retained');
    try { expect(await admitted.source.readChunk({ offset: 0, length: bytes.length })).toEqual(bytes); }
    finally { admitted.release(); }
    await expect(manager.invokeLocal(RPC_METHODS.DAEMON_TRANSFER_UPLOAD_ABORT, { uploadId: opened.uploadId }))
      .resolves.toEqual({ success: true });

    await writeFile(join(directory, 'download.bin'), bytes);
    const download: unknown = await manager.invokeLocal(RPC_METHODS.DAEMON_TRANSFER_DOWNLOAD_INIT,
      { t: 'session_file_download_v1', path: 'download.bin' });
    if (!download || typeof download !== 'object' || !('downloadId' in download) || typeof download.downloadId !== 'string') throw new Error('Raw download was not opened');
    const downloaded = z.object({ success: z.literal(true), contentBase64: z.string() })
      .parse(await manager.invokeLocal(RPC_METHODS.DAEMON_TRANSFER_DOWNLOAD_CHUNK, { downloadId: download.downloadId, index: 0 }));
    expect(Buffer.from(downloaded.contentBase64, 'base64')).toEqual(bytes);
    await expect(manager.invokeLocal(RPC_METHODS.DAEMON_TRANSFER_DOWNLOAD_FINALIZE, { downloadId: download.downloadId }))
      .resolves.toEqual({ success: true });
  } finally {
    await registration.dispose(); await lifecycle.stop(); await store.dispose();
    await rm(directory, { recursive: true, force: true });
  }
});

const preparedHomeId = 'authenticated-home';

function registerPreparedFilesystemRpc(lifecycle: ReturnType<typeof createDirectTransferServerLifecycle>) {
  const manager = new RpcHandlerManager({ scopePrefix: 'machine', encryptionMode: 'plain', logger() {},
    authorizeRequest: (request, source) => authorizeMachineRpcRequest(request, {
      machineId: 'machine', resolveCustodianAccountId: async () => 'owner', resolveInstallationId: () => 'installation',
      verifyMachineAdmission: async () => false,
    }, source),
  });
  const registration = registerMachineRpcHandlers({ rpcHandlerManager: manager, handlers: {
    spawnSession: async () => ({ type: 'error', errorCode: 'UNEXPECTED', errorMessage: 'Unavailable in transfer test' }),
    stopSession: async () => true, requestShutdown() {},
    preparedMachineTransfer: { request: lifecycle.requestPreparedTransfer, readHomeId: async () => preparedHomeId },
  } });
  return { registration, call: (accountId: string, method: string, params: Omit<PreparedTransferRpcRequestV1, 't'>) =>
    manager.handleRequest({ method: `machine:${method}`, callerAuthority: 'present_user',
      params: { t: 'prepared_machine_transfer_v1', ...params },
      machineAdmission: { actorAccountId: accountId, custodianAccountId: 'owner', machineId: 'machine',
        installationId: 'installation', role: 'use', encryptionMode: 'plain' },
    }, undefined, 'authenticated_home_socket') };
}

it('serves an approved workspace export through registered prepared RPC phases and settles its original owner', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'happier-prepared-rpc-seam-'));
  const lifecycle = createDirectTransferServerLifecycle({ bindPort: 0, listenerClasses: ['loopback_http'] });
  const { registration, call: callPrepared } = registerPreparedFilesystemRpc(lifecycle);
  try {
    const bytes = Buffer.from([0, 255, 128, 10]);
    await writeFile(join(directory, 'binary.bin'), bytes);
    const scope = { rootPath: directory, requesterAccountId: 'account', destinationId: 'browser' };
    const prepared = await prepareWorkspaceFileExport({ lifecycle, filesystemScope: scope,
      request: { workingDirectory: directory, path: 'binary.bin', asZip: false } });
    const endpoint = prepared.endpointCandidates[0];
    if (!endpoint?.authorizationToken) throw new Error('Prepared capability is unavailable');
    const basePath = new URL(endpoint.url).pathname;
    const recipient = await createFiniteTransferRecipient();
    const request = { authorizationToken: endpoint.authorizationToken, recipientPublicKeyBase64: recipient.recipientPublicKeyBase64 };
    const call = async (method: string, path: string, httpMethod: 'GET' | 'POST', body?: Parameters<typeof callPrepared>[2]['body']) =>
      PreparedTransferRpcResponseV1Schema.parse(await callPrepared(scope.requesterAccountId, method, { ...request, path, httpMethod, ...(body === undefined ? {} : { body }) }));
    const opened = await call(RPC_METHODS.DAEMON_TRANSFER_DOWNLOAD_INIT, `${basePath}/open`, 'POST');
    expect(opened.status).toBe(200);
    expect(JSON.parse(opened.body)).toMatchObject({ transferId: prepared.transferId, sizeBytes: bytes.length });
    const refused = PreparedTransferRpcResponseV1Schema.parse(await callPrepared(scope.requesterAccountId, RPC_METHODS.DAEMON_TRANSFER_DOWNLOAD_CHUNK,
      { ...request, authorizationToken: 'wrong-capability', path: `${basePath}/chunks/0`, httpMethod: 'GET' }));
    expect(refused.status).toBe(401);
    await expect(callPrepared(scope.requesterAccountId, RPC_METHODS.DAEMON_TRANSFER_DOWNLOAD_INIT,
      { ...request, path: `${basePath}/chunks/0`, httpMethod: 'GET' })).resolves.toMatchObject({ errorCode: 'RPC_FORBIDDEN' });
    const chunkResponse = await call(RPC_METHODS.DAEMON_TRANSFER_DOWNLOAD_CHUNK, `${basePath}/chunks/0`, 'GET');
    expect(chunkResponse.status).toBe(200);
    const reader = await openFiniteTransfer({
      context: { homeId: preparedHomeId, accountId: scope.requesterAccountId,
        grantId: prepared.transferId, transferId: prepared.transferId, direction: 'download' },
      manifest: JSON.parse(opened.body), recipient,
    });
    expect(Buffer.from(await reader.openChunk(0, JSON.parse(chunkResponse.body).payloadBase64))).toEqual(bytes);
    const settled = lifecycle.waitForFilesystemExportSettlement(prepared.transferId, scope);
    expect((await call(RPC_METHODS.DAEMON_TRANSFER_DOWNLOAD_FINALIZE, `${basePath}/complete`, 'POST',
      { destinationId: scope.destinationId, success: true, sizeBytes: bytes.length, manifestHash: prepared.manifestHash })).status).toBe(200);
    await expect(settled).resolves.toEqual({ success: true, sizeBytes: bytes.length, manifestHash: prepared.manifestHash });
    expect((await call(RPC_METHODS.DAEMON_TRANSFER_DOWNLOAD_CHUNK, `${basePath}/chunks/0`, 'GET')).status).toBe(401);
    const cancelled = await prepareWorkspaceFileExport({ lifecycle, filesystemScope: scope,
      request: { workingDirectory: directory, path: 'binary.bin', asZip: false } });
    const cancellationEndpoint = cancelled.endpointCandidates[0];
    if (!cancellationEndpoint?.authorizationToken) throw new Error('Cancellation capability is unavailable');
    const cancellationSettlement = lifecycle.waitForFilesystemExportSettlement(cancelled.transferId, scope);
    const cancellationResponse = PreparedTransferRpcResponseV1Schema.parse(await callPrepared(scope.requesterAccountId, RPC_METHODS.DAEMON_TRANSFER_DOWNLOAD_ABORT,
      { ...request, authorizationToken: cancellationEndpoint.authorizationToken,
        path: `${new URL(cancellationEndpoint.url).pathname}/complete`, httpMethod: 'POST',
        body: { destinationId: scope.destinationId, success: false, error: 'Cancelled by recipient', errorCode: 'cancelled' } }));
    expect(cancellationResponse.status).toBe(200);
    await expect(cancellationSettlement).resolves.toMatchObject({ success: false, errorCode: 'cancelled' });
  } finally {
    await registration.dispose();
    await lifecycle.stop();
    await rm(directory, { recursive: true, force: true });
  }
});

it('writes and aborts the original prepared import through registered RPC phases', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'happier-prepared-import-rpc-seam-'));
  const lifecycle = createDirectTransferServerLifecycle({ bindPort: 0, listenerClasses: ['loopback_http'] });
  const { registration, call: callPrepared } = registerPreparedFilesystemRpc(lifecycle);
  try {
    const scope = { rootPath: directory, requesterAccountId: 'account' };
    const bytes = Buffer.from([0, 255, 128, 10]);
    const prepared = await lifecycle.prepareImportSession({ t: 'session_file_upload_v1', workingDirectory: directory,
      path: 'received.bin', sizeBytes: bytes.length, overwrite: false }, scope, undefined, true);
    const sender = await startFiniteTransfer({
      context: { homeId: preparedHomeId, accountId: scope.requesterAccountId,
        grantId: prepared.uploadId, transferId: prepared.uploadId, direction: 'upload' },
      manifest: { transferId: prepared.uploadId, sizeBytes: bytes.length, totalChunks: 1, manifestHash: createTransferManifestHash(bytes) },
      recipientPublicKeyBase64: prepared.recipientPublicKeyBase64,
    });
    const chunk = { payloadBase64: await sender.sealChunk(0, bytes),
      encryptedDataKeyEnvelopeBase64: sender.manifest.encryptedDataKeyEnvelopeBase64 };
    const basePath = new URL(prepared.endpointCandidates[0]!.url).pathname;
    const written = PreparedTransferRpcResponseV1Schema.parse(await callPrepared(scope.requesterAccountId, RPC_METHODS.DAEMON_TRANSFER_UPLOAD_CHUNK,
      { path: `${basePath}/chunks/0`, httpMethod: 'PUT', body: chunk }));
    expect(written.status).toBe(200);
    const settlement = lifecycle.waitForImportTransferSettlement(prepared.uploadId, scope);
    const finalized = PreparedTransferRpcResponseV1Schema.parse(await callPrepared(scope.requesterAccountId, RPC_METHODS.DAEMON_TRANSFER_UPLOAD_FINALIZE,
      { path: `${basePath}/finalize`, httpMethod: 'POST' }));
    expect(finalized.status).toBe(200);
    await expect(settlement).resolves.toMatchObject({ success: true, finalized: { path: 'received.bin' } });
    expect(await readFile(join(directory, 'received.bin'))).toEqual(bytes);
    const cancelled = await lifecycle.prepareImportSession({ t: 'session_file_upload_v1', workingDirectory: directory,
      path: 'cancelled.bin', sizeBytes: bytes.length, overwrite: false }, scope, undefined, true);
    const cancellationSettlement = lifecycle.waitForImportTransferSettlement(cancelled.uploadId, scope);
    const aborted = PreparedTransferRpcResponseV1Schema.parse(await callPrepared(scope.requesterAccountId, RPC_METHODS.DAEMON_TRANSFER_UPLOAD_ABORT,
      { path: `${new URL(cancelled.endpointCandidates[0]!.url).pathname}/abort`, httpMethod: 'POST' }));
    expect(aborted.status).toBe(200);
    await expect(cancellationSettlement).resolves.toMatchObject({ success: false, errorCode: 'cancelled' });
    await expect(readFile(join(directory, 'cancelled.bin'))).rejects.toMatchObject({ code: 'ENOENT' });
  } finally {
    await registration.dispose(); await lifecycle.stop(); await rm(directory, { recursive: true, force: true });
  }
});

it('copies a file through the Home’s prepared phases for the requester on another Account’s machine', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'happier-prepared-copy-rpc-'));
  const lifecycle = createDirectTransferServerLifecycle({ bindPort: 0, listenerClasses: ['loopback_http'] });
  const receiver = registerPreparedFilesystemRpc(lifecycle);
  const store = createActionOperationStore();
  let sequence = 0;
  const runner = createActionOperationRunner({ store, generateOperationId: () => `home-copy-${++sequence}`,
    resolveAction: actionId => ({ actionId, title: 'File transfer', operation: { version: 1, visibility: 'activity',
      progress: 'reported', presentation: { onStart: 'activity' } } }) });
  const effect = createPreparedFilesystemTransferActionExecutor({ lifecycle, workingDirectory: directory,
    accessPolicy: { kind: 'restrictedRoots', roots: [directory] } });
  const accountId = 'guest';
  const client = createPreparedFilesystemTransferClient({
    openMachineTunnel: async () => { throw Object.assign(new Error('Peer route unavailable'), { code: 'peer_unavailable' }); },
    // The test transport replaces only the Home socket. Actual RPC admission, prepared capabilities and bytes remain real.
    resolvePreparedCopyRpc: async () => ({
      homeId: preparedHomeId, accountId,
      invoke: (method, { t: _tag, ...payload }) => receiver.call(accountId, method, payload),
    }),
    executeAction: async (actionId, input, context) => {
      if (actionId === 'action.operations.get') {
        const operations = createActionOperationRpcHandlers({ store, runner,
          machineId: 'machine', resolveAccountId: async () => accountId });
        const result = await executeActionOperationActionV1({ actionId,
          input: ActionOperationActionInputSchemasV1[actionId].parse(input), transport: ({ payload }) => operations.get(payload) });
        return { ok: true, result };
      }
      return runner.observe({ actionId, scope: { accountId, machineId: 'machine' },
        execute: async operation => projectPreparedFilesystemActionResult(await effect({ actionId, input,
          context: { ...context, runtimeAccountId: 'owner', operationAcceptance: operation.operationAcceptance, signal: operation.signal },
          requesterAccountId: accountId })) });
    },
  });
  try {
    const bytes = Buffer.from([0, 255, 128, 42]);
    await writeFile(join(directory, 'Grüße.bin'), bytes);
    const target = { serverId: 'home', machineId: 'machine', rootPath: directory };
    const result = await client.copy({ source: { ...target, path: 'Grüße.bin' },
      destination: { ...target, path: 'received.bin' }, overwrite: false, recursive: false });
    expect(result, JSON.stringify(result)).toMatchObject({ success: true, status: 'completed' });
    expect(await readFile(join(directory, 'received.bin'))).toEqual(bytes);
  } finally {
    await receiver.registration.dispose();
    await lifecycle.stop();
    await rm(directory, { recursive: true, force: true });
  }
});
