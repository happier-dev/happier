import { open } from 'node:fs/promises';
import { CredentialRequestRedirectError, fetchWithCredentialRedirectRefusal } from '@happier-dev/cli-common/homeTarget';
import { createHappierTempDir, removeHappierTempDirAsync } from '@happier-dev/cli-common/tempDirs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { z } from 'zod/mini';
import { createFiniteUploadSender, TRANSFER_FINALIZE_RECOVERY_REQUIRED_ERROR_CODE } from '@happier-dev/transfers/node';
import { bindPreparedUploadEnvelope, bindTransferEnvelope, createPreparedMachineTransferRpcRequester, selectTransferEnvelopeFormat, uploadInChunks, type FiniteCarrierAdmission, type PreparedMachineTransferRpc, type TransferEnvelope } from '@happier-dev/transfers';
import {
  FilesystemUploadOutputSchema, FilesystemDownloadOutputSchema, FilesystemCopyOutputSchema,
  type FilesystemUploadOutput, type FilesystemDownloadOutput, type FilesystemTransferActionId,
  type FilesystemUploadInput, type FilesystemPreparedCopyInput, type FilesystemTargetCopyInput, type FilesystemCopyOutput,
} from '@happier-dev/protocol/actions/filesystemActionFamily';
import { ActionOperationGetV1ResponseSchema } from '@happier-dev/protocol/actions/operations/v1';
import { ActionApprovalRequestCreatedResultSchema, projectActionFailureCauseV1, type ActionApprovalRequestCreatedResult, type ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import { MACHINE_CARRIER_UNAVAILABLE_CODE, MachineCarrierError, machineCarrierUnavailableError } from '@/daemon/peer/iroh/machineCarrier';
import { logger } from '@/ui/logger';
import type { FiniteTransferMachineTunnel } from '@/workspaces/sync/workspaceSyncMachineCarrierStream';
import { requestDirectPeerTransferToFile } from './directPeerTransport';
import { DirectTransferImportFinalizeRecoveryFailureResponseSchema, encodeDirectPeerTransferPathKey } from './directPeerTransport/protocol';
import { createFileTransferPayloadSource, resolveTransferPayloadManifestHash } from './transferPayloadSource';
import { readJsonResponseWithBodyLimit } from './directPeerTransport/requestTransfer';
import { resolveDirectPeerTransferOpenBodyMaxBytes } from './transferRuntimeConfig';
import { carryActionFailureDiagnostic, withActionFailureCauseDiagnostic, withActionFailureDiagnostic } from '@happier-dev/protocol/actions/executor/actionFailureDiagnostic';
import { normalizeActionExecutorThrownError } from '@happier-dev/protocol/actions/executor/resultProjection';
import { settleFilesystemTransferCleanup } from './settleFilesystemTransferCleanup';

const ENTRY_TREE_PAYLOAD_CONCURRENCY = 6;

function readTransferFailureCode(error: unknown): string | undefined {
  if (!error || typeof error !== 'object') return undefined;
  if ('errorCode' in error && typeof error.errorCode === 'string') return error.errorCode;
  return 'code' in error && typeof error.code === 'string' ? error.code : undefined;
}

const FinalizeSchema = z.union([
  z.strictObject({ success: z.literal(true), finalized: z.strictObject({ success: z.literal(true), path: z.string(), sizeBytes: z.number(), result: z.optional(z.unknown()) }), sha256: z.string() }),
  z.strictObject({ success: z.literal(false), error: z.string(), errorCode: z.optional(z.string()), keepSession: z.optional(z.boolean()), expiresAt: z.optional(z.number()) }),
]);
const ChunkSchema = z.union([z.strictObject({ success: z.literal(true) }),
  z.strictObject({ success: z.literal(false), error: z.string() })]);

function bindDownloadEnvelope(admission: FiniteCarrierAdmission | undefined): TransferEnvelope {
  const envelope = bindTransferEnvelope(admission);
  if (envelope.format === 'unavailable') throw machineCarrierUnavailableError();
  return envelope;
}

type CopyCarrier = Readonly<{
  endpoint: (url: string) => string;
  bind: (operationId: string) => Readonly<{ finiteAdmission?: FiniteCarrierAdmission; request?: typeof fetch }>;
  close?: () => Promise<void>;
}>;

/** Headless finite-file adapter. Admission and lifecycle remain the remote Action owner. */
export function createPreparedFilesystemTransferClient(params: Readonly<{
  openMachineTunnel: (input: Readonly<{ targetMachineId: string; serverId?: string; signal?: AbortSignal }>) => Promise<FiniteTransferMachineTunnel>;
  resolvePreparedCopyRpc?: (request: Readonly<{ targetMachineId: string; serverId?: string; signal?: AbortSignal }>) =>
    Promise<Readonly<{ homeId: string; accountId: string; invoke: PreparedMachineTransferRpc }> | undefined>;
  executeAction: (actionId: FilesystemTransferActionId | 'daemon.filesystem.copy' | 'action.operations.get', input: unknown, context: ActionExecutorContext) => Promise<ActionExecuteResult>;
}>) {
  const openCopyCarrier = async (leg: 'source' | 'destination', request: Parameters<typeof params.openMachineTunnel>[0]): Promise<CopyCarrier> => {
    const rpc = await params.resolvePreparedCopyRpc?.(request);
    if (rpc) return {
      endpoint: url => url,
      bind: operationId => ({
        finiteAdmission: { homeId: rpc.homeId, accountId: rpc.accountId, grantId: operationId },
        request: createPreparedMachineTransferRpcRequester({ resolveOperationId: () => operationId, invoke: rpc.invoke }),
      }),
    };
    try {
      const tunnel = await params.openMachineTunnel(request);
      return { endpoint: url => carrierUrl(url, tunnel.localPort), bind: () => ({ finiteAdmission: tunnel.finiteAdmission }), close: tunnel.close };
    } catch (error) {
      if (error instanceof MachineCarrierError && error.code === MACHINE_CARRIER_UNAVAILABLE_CODE && 'failureCause' in error) {
        request.signal?.throwIfAborted();
        const cause = projectActionFailureCauseV1(error);
        const failureCause = { ...cause, phase: `daemon.filesystem.copy.${leg}.${cause.phase}` };
        logger.warnLocalFile('[Filesystem copy] Iroh Machine carrier unavailable', failureCause);
        throw Object.assign(error, { failureCause });
      }
      throw error;
    }
  };
  const invoke = async (actionId: FilesystemTransferActionId | 'daemon.filesystem.copy' | 'action.operations.get', input: unknown, targetMachineId: string, serverId?: string, signal?: AbortSignal) => {
    const result = await params.executeAction(actionId, input, { externalActionTarget: { kind: 'machine', machineId: targetMachineId },
      ...(serverId ? { serverId } : {}), ...(signal ? { signal } : {}) });
    if (!result.ok) throw withActionFailureCauseDiagnostic(
      Object.assign(new Error(result.error, { cause: result }), { errorCode: result.errorCode }), result, actionId);
    return result.result;
  };
  const client = {
    async upload(input: Readonly<{ targetMachineId: string; serverId?: string; rootPath: string; path: string;
      sourcePath: string; source?: FilesystemUploadInput['source']; overwrite: boolean; signal?: AbortSignal;
      preparedCopy?: FilesystemPreparedCopyInput;
      preparedAdmission?: Extract<FilesystemUploadOutput, { success: true; status: 'accepted' }> }>): Promise<FilesystemUploadOutput | ActionApprovalRequestCreatedResult> {
      let file: Awaited<ReturnType<typeof open>> | undefined;
      let tunnel: Awaited<ReturnType<typeof params.openMachineTunnel>> | undefined;
      let preparedUploadId: string | undefined;
      let preparedAbortEndpoint: string | undefined;
      let abortConfirmed = false;
      let acceptedImport = input.preparedAdmission !== undefined;
      const failure = (error: string, errorCode?: string, confirmedReceiverFailure = false): FilesystemUploadOutput =>
        acceptedImport && !abortConfirmed
          // Retained custody does not erase a confirmed receiver refusal. Only
          // a missing cause is indeterminate; staging may still need recovery.
          ? { success: false, status: 'unknown', error,
              errorCode: confirmedReceiverFailure ? errorCode ?? 'indeterminate' : 'indeterminate' }
          : { success: false, status: input.signal?.aborted ? 'cancelled' : 'failed', error, ...(errorCode ? { errorCode } : {}) };
      try {
        const format = selectTransferEnvelopeFormat();
        tunnel = await params.openMachineTunnel({ targetMachineId: input.targetMachineId,
          ...(input.serverId ? { serverId: input.serverId } : {}), ...(input.signal ? { signal: input.signal } : {}) });
        const earlyEnvelope = bindTransferEnvelope(tunnel.finiteAdmission, format);
        if (earlyEnvelope.format === 'unavailable') return failure('Machine transfer carrier is unavailable', earlyEnvelope.errorCode, true);
        file = await open(input.sourcePath, 'r');
        const stat = await file.stat();
        const sourceId = input.source?.sourceId ?? randomUUID();
        const manifestHash = await resolveTransferPayloadManifestHash(createFileTransferPayloadSource({ filePath: input.sourcePath, sizeBytes: stat.size }));
        const sha256 = manifestHash.slice('sha256:'.length);
        if (input.source && (input.source.sizeBytes !== stat.size || (input.source.sha256 && input.source.sha256.toLowerCase() !== sha256))) {
          return failure('Prepared source does not match the local file', 'source_identity_mismatch');
        }
        const admission = input.preparedAdmission ?? await invoke(input.preparedCopy ? 'daemon.filesystem.copy' : 'daemon.filesystem.upload', input.preparedCopy ?? {
          rootPath: input.rootPath, path: input.path, overwrite: input.overwrite, source: { sourceId, sizeBytes: stat.size, sha256 },
        }, input.targetMachineId, input.serverId, input.signal);
        const approval = ActionApprovalRequestCreatedResultSchema.safeParse(admission);
        if (approval.success) return approval.data;
        const receipt = FilesystemUploadOutputSchema.parse(admission);
        if (!receipt.success || receipt.status !== 'accepted') return receipt;
        acceptedImport = true;
        preparedUploadId = receipt.prepared.uploadId;
        if (receipt.sourceId !== sourceId || receipt.prepared.expectedSizeBytes !== stat.size) throw new Error('Prepared upload source identity does not match');
        const candidate = receipt.prepared.endpointCandidates[0];
        if (!candidate) throw new Error('Prepared upload endpoints are unavailable');
        const url = carrierUrl(candidate.url, tunnel.localPort);
        preparedAbortEndpoint = appendEndpoint(url, 'abort');
        const envelope = bindPreparedUploadEnvelope({ requiredFormat: format, recipientPublicKeyBase64: receipt.prepared.recipientPublicKeyBase64,
          admission: tunnel.finiteAdmission });
        if (envelope.format === 'unavailable') throw machineCarrierUnavailableError();
        const result = await uploadPreparedFile({ file, prepared: receipt.prepared, endpoint: url, signal: input.signal, envelope,
          abort: async () => {
            const result = await postJson(appendEndpoint(url, 'abort'));
            abortConfirmed = ChunkSchema.parse(result).success;
            return result;
          },
        });
        if (!result.success) return carryActionFailureDiagnostic(result.errorCode === 'indeterminate'
          ? { success: false, status: 'unknown', error: result.error ?? 'Upload failed', errorCode: 'indeterminate' }
          : failure(result.error ?? 'Upload failed', result.errorCode, true), result);
        if (!('finalized' in result)) throw new Error('Prepared upload finalize result is unavailable');
        return { success: true, status: 'completed', transferId: receipt.prepared.uploadId, sourceId,
          path: result.finalized.path, sizeBytes: result.finalized.sizeBytes, sha256: result.sha256 };
      } catch (error) {
        if (preparedUploadId && preparedAbortEndpoint) {
          try { abortConfirmed = ChunkSchema.parse(await postJson(preparedAbortEndpoint)).success; } catch { /* The admitted owner retains unconfirmed custody. */ }
        }
        if (error instanceof CredentialRequestRedirectError) throw error;
        const normalized = normalizeActionExecutorThrownError(error, 'daemon.filesystem.upload');
        return withActionFailureDiagnostic(withActionFailureCauseDiagnostic(failure(normalized.error,
          readTransferFailureCode(error)), normalized, 'daemon.filesystem.upload'),
          { phase: 'daemon.filesystem.upload', causeKind: 'native_failure', error });
      } finally {
        await settleFilesystemTransferCleanup('daemon.filesystem.upload.cleanup.file', () => file?.close());
        await settleFilesystemTransferCleanup('daemon.filesystem.upload.cleanup.carrier', () => tunnel?.close());
      }
    },
    async download(input: Readonly<{ targetMachineId: string; serverId?: string; rootPath: string; path: string;
      destinationPath: string; destinationId?: string; asZip: boolean; signal?: AbortSignal }>): Promise<FilesystemDownloadOutput | ActionApprovalRequestCreatedResult> {
      let tunnel: Awaited<ReturnType<typeof params.openMachineTunnel>> | undefined;
      let receipt: Extract<FilesystemDownloadOutput, { success: true; status: 'accepted' }> | undefined;
      let destinationClosed = false;
      try {
        const destinationId = input.destinationId ?? randomUUID();
        const [admissionOutcome, tunnelOutcome] = await Promise.allSettled([
          invoke('daemon.filesystem.download', {
            rootPath: input.rootPath, path: input.path, asZip: input.asZip, destination: { destinationId },
          }, input.targetMachineId, input.serverId, input.signal),
          params.openMachineTunnel({ targetMachineId: input.targetMachineId, ...(input.serverId ? { serverId: input.serverId } : {}), ...(input.signal ? { signal: input.signal } : {}) }),
        ]);
        if (tunnelOutcome.status === 'fulfilled') tunnel = tunnelOutcome.value;
        if (admissionOutcome.status === 'rejected') throw admissionOutcome.reason;
        const admission = admissionOutcome.value;
        const approval = ActionApprovalRequestCreatedResultSchema.safeParse(admission);
        if (approval.success) return approval.data;
        const accepted = FilesystemDownloadOutputSchema.parse(admission);
        if (!accepted.success || accepted.status !== 'accepted') return accepted;
        receipt = accepted;
        if (receipt.destinationId !== destinationId) throw new Error('Prepared download destination identity does not match');
        if (tunnelOutcome.status === 'rejected') throw tunnelOutcome.reason;
        const { localPort, finiteAdmission } = tunnelOutcome.value;
        const envelope = bindDownloadEnvelope(finiteAdmission);
        const candidates = receipt.prepared.endpointCandidates.map(candidate => ({ ...candidate, kind: 'http' as const,
          url: carrierUrl(candidate.url, localPort) }));
        const result = await requestDirectPeerTransferToFile({ transferId: receipt.prepared.transferId, endpointCandidates: candidates,
          envelope,
          destinationPath: input.destinationPath, expectedSizeBytes: receipt.prepared.sizeBytes,
          expectedManifestHash: receipt.prepared.manifestHash, ...(input.signal ? { signal: input.signal } : {}) });
        destinationClosed = true;
        const candidate = candidates[0];
        if (!candidate) throw new Error('Prepared download endpoints are unavailable');
        const ack = await postJson(appendEndpoint(candidate.url, 'complete'), { success: true, destinationId,
          sizeBytes: result.sizeBytes, manifestHash: result.manifestHash }, undefined, 'POST', candidate.authorizationToken);
        if (!ChunkSchema.parse(ack).success) return { success: false, status: 'unknown', error: 'Download completion was not acknowledged', errorCode: 'indeterminate' };
        return { success: true, status: 'completed', transferId: receipt.prepared.transferId, destinationId,
          name: receipt.prepared.name, sizeBytes: result.sizeBytes, sha256: result.manifestHash.slice('sha256:'.length) };
      } catch (error) {
        if (receipt && !destinationClosed && tunnel) {
          const candidate = receipt.prepared.endpointCandidates[0];
          if (candidate) await postJson(appendEndpoint(carrierUrl(candidate.url, tunnel.localPort), 'complete'), {
            success: false, destinationId: receipt.destinationId, error: error instanceof Error ? error.message : 'Download failed',
            ...(input.signal?.aborted ? { errorCode: 'cancelled' } : {}),
          }, undefined, 'POST', candidate.authorizationToken).catch(() => undefined);
        }
        if (error instanceof CredentialRequestRedirectError) throw error;
        const normalized = normalizeActionExecutorThrownError(error, 'daemon.filesystem.download');
        return withActionFailureDiagnostic(withActionFailureCauseDiagnostic({ success: false, status: destinationClosed ? 'unknown' : input.signal?.aborted ? 'cancelled' : 'failed',
          error: normalized.error,
          ...(destinationClosed ? { errorCode: 'indeterminate' } : { errorCode: readTransferFailureCode(error) }) }, normalized, 'daemon.filesystem.download'),
          { phase: 'daemon.filesystem.download', causeKind: 'native_failure', error });
      } finally {
        await settleFilesystemTransferCleanup('daemon.filesystem.download.cleanup.carrier', () => tunnel?.close());
      }
    },
    async copy(input: (Omit<FilesystemPreparedCopyInput, 'kind'> | Omit<FilesystemTargetCopyInput, 'kind'>) & Readonly<{ signal?: AbortSignal;
      preparedAdmission?: Extract<FilesystemUploadOutput, { success: true; status: 'accepted' }> }>): Promise<FilesystemCopyOutput | ActionApprovalRequestCreatedResult> {
      if ('kind' in input.source && input.source.kind === 'entry_tree') return { success: false, status: 'failed',
        error: 'The original prepared entry export capability is required.', errorCode: 'filesystem_transfer_custody_required' };
      if (!('kind' in input.source)) return await copyEntry(input);
      let temporaryDirectory: string | undefined;
      try {
        temporaryDirectory = createHappierTempDir({ purpose: 'filesystem-copy' });
        const sourcePath = join(temporaryDirectory, 'source');
        const downloaded = await client.download({ targetMachineId: input.source.machineId, serverId: input.source.serverId,
          rootPath: input.source.rootPath, path: input.source.path, destinationPath: sourcePath, asZip: false,
          ...(input.signal ? { signal: input.signal } : {}) });
        if ('kind' in downloaded || !downloaded.success) return input.preparedAdmission
          ? { success: false, status: 'unknown', error: 'The admitted copy could not consume its source', errorCode: 'indeterminate' } : downloaded;
        if (downloaded.status !== 'completed' || ('sourceId' in input.source && (downloaded.sizeBytes !== input.source.sizeBytes
          || downloaded.sha256.toLowerCase() !== input.source.sha256.toLowerCase()))) {
          return { success: false, status: input.preparedAdmission ? 'unknown' : 'failed', error: 'Prepared copy source identity does not match the admitted bytes',
            errorCode: input.preparedAdmission ? 'indeterminate' : 'source_identity_mismatch' };
        }
        const source = input.source;
        return await client.upload({ targetMachineId: input.destination.machineId, serverId: input.destination.serverId,
          rootPath: input.destination.rootPath, path: input.destination.path, sourcePath,
          source, overwrite: input.overwrite,
          preparedCopy: { kind: 'prepared_transfer', source, destination: input.destination,
            overwrite: input.overwrite, recursive: input.recursive },
          ...(input.preparedAdmission ? { preparedAdmission: input.preparedAdmission } : {}), ...(input.signal ? { signal: input.signal } : {}) });
      } catch (error) {
        if (error instanceof CredentialRequestRedirectError) throw error;
        const normalized = normalizeActionExecutorThrownError(error, 'daemon.filesystem.copy');
        return withActionFailureDiagnostic(withActionFailureCauseDiagnostic({ success: false, status: input.preparedAdmission ? 'unknown' : input.signal?.aborted ? 'cancelled' : 'failed',
          error: normalized.error,
          ...(input.preparedAdmission ? { errorCode: 'indeterminate' } : { errorCode: readTransferFailureCode(error) }) }, normalized, 'daemon.filesystem.copy'),
          { phase: 'daemon.filesystem.copy', causeKind: 'native_failure', error });
      } finally {
        await settleFilesystemTransferCleanup('daemon.filesystem.copy.cleanup.staging',
          () => temporaryDirectory && removeHappierTempDirAsync(temporaryDirectory),
          'Private copy bytes may remain in the temporary directory');
      }
    },
  };
  const copyEntry = async (input: (Omit<FilesystemPreparedCopyInput, 'kind'> | Omit<FilesystemTargetCopyInput, 'kind'>) & Readonly<{ signal?: AbortSignal }>): Promise<FilesystemCopyOutput | ActionApprovalRequestCreatedResult> => {
    let stagingDirectory: string | undefined;
    let sourceCarrier: CopyCarrier | undefined;
    let destinationCarrier: CopyCarrier | undefined;
    let sourceReceipt: Extract<FilesystemDownloadOutput, { success: true; status: 'accepted' }> | undefined;
    let copyReceipt: Extract<FilesystemCopyOutput, { success: true; status: 'accepted' }> | undefined;
    let retainImports = false;
    let sourceClosed = false;
    try {
      const custody = createHappierTempDir({ purpose: 'filesystem-entry-copy' });
      stagingDirectory = custody;
      const destinationId = randomUUID();
      const [admissionOutcome, sourceCarrierOutcome] = await Promise.allSettled([
        invoke('daemon.filesystem.download', { rootPath: input.source.rootPath, path: input.source.path,
          asZip: false, format: 'entry_tree', destination: { destinationId } }, input.source.machineId, input.source.serverId, input.signal),
        openCopyCarrier('source', { serverId: input.source.serverId, targetMachineId: input.source.machineId, signal: input.signal }),
      ]);
      if (sourceCarrierOutcome.status === 'fulfilled') sourceCarrier = sourceCarrierOutcome.value;
      if (admissionOutcome.status === 'rejected') throw admissionOutcome.reason;
      const admission = admissionOutcome.value;
      const approval = ActionApprovalRequestCreatedResultSchema.safeParse(admission);
      if (approval.success) return approval.data;
      const receipt = FilesystemDownloadOutputSchema.parse(admission);
      if (!receipt.success || receipt.status !== 'accepted') return receipt;
      sourceReceipt = receipt;
      if (!('entryTree' in receipt) || receipt.destinationId !== destinationId) throw new Error('Entry source custody is unavailable');
      if (receipt.entryTree.expectation.kind === 'missing') throw new Error('Copy source is missing');
      if (receipt.entryTree.expectation.kind === 'directory' && !input.recursive) throw new Error('A directory copy requires recursive=true');
      if ('kind' in input.source && input.source.kind === 'entry_tree' && (input.source.sizeBytes !== receipt.prepared.sizeBytes
        || `sha256:${input.source.sha256.toLowerCase()}` !== receipt.prepared.manifestHash.toLowerCase()
        || JSON.stringify(input.source.entryTree) !== JSON.stringify(receipt.entryTree))) throw new Error('Prepared entry source identity changed');
      if (sourceCarrierOutcome.status === 'rejected') throw sourceCarrierOutcome.reason;
      const sourceRoute = sourceCarrierOutcome.value;
      const payloads = [{ transferId: receipt.entryTree.operationId, sizeBytes: receipt.prepared.sizeBytes, manifestHash: receipt.prepared.manifestHash }, ...receipt.entryTree.blobs];
      const payloadByTransferId = new Map(payloads.map(payload => [payload.transferId, payload]));
      const sourceFiles = new Map<string, string>();
      const downloadAbort = new AbortController();
      const downloadSignal = input.signal ? AbortSignal.any([input.signal, downloadAbort.signal]) : downloadAbort.signal;
      let nextDownloadIndex = 0;
      let firstDownloadError: unknown;
      let hasDownloadError = false;
      const downloadWorkers = Math.min(ENTRY_TREE_PAYLOAD_CONCURRENCY, payloads.length);
      await Promise.all(Array.from({ length: downloadWorkers }, async () => {
        while (!hasDownloadError) {
          const index = nextDownloadIndex++;
          if (index >= payloads.length) return;
          const payload = payloads[index]!;
          const destinationPath = join(custody, `payload-${index}`);
          const candidates = receipt.prepared.endpointCandidates.map(candidate => ({ ...candidate, kind: 'http' as const,
            url: payloadEndpoint(sourceRoute.endpoint(candidate.url), payload.transferId) }));
          try {
            const { finiteAdmission, request } = sourceRoute.bind(payload.transferId);
            await requestDirectPeerTransferToFile({ transferId: payload.transferId, endpointCandidates: candidates, destinationPath,
              envelope: bindDownloadEnvelope(finiteAdmission), ...(request ? { fetchFn: request } : {}),
              expectedSizeBytes: payload.sizeBytes, expectedManifestHash: payload.manifestHash, signal: downloadSignal });
            sourceFiles.set(payload.transferId, destinationPath);
          } catch (error) {
            if (!hasDownloadError) {
              hasDownloadError = true;
              firstDownloadError = error;
              downloadAbort.abort();
            }
            return;
          }
        }
      }));
      if (hasDownloadError) throw firstDownloadError;
      sourceClosed = true;
      const sourceCandidate = receipt.prepared.endpointCandidates[0];
      if (!sourceCandidate) throw new Error('Entry export endpoints are unavailable');
      const acknowledged = ChunkSchema.parse(await postJson(appendEndpoint(sourceRoute.endpoint(sourceCandidate.url), 'complete'),
        { success: true, destinationId, sizeBytes: receipt.prepared.sizeBytes, manifestHash: receipt.prepared.manifestHash },
        undefined, 'POST', sourceCandidate.authorizationToken, false, sourceRoute.bind(receipt.prepared.transferId).request));
      if (!acknowledged.success) return { success: false, status: 'unknown', error: 'Source completion is unconfirmed', errorCode: 'indeterminate' };
      const source = { ...input.source, kind: 'entry_tree' as const, sourceId: 'sourceId' in input.source ? input.source.sourceId : receipt.prepared.transferId,
        sizeBytes: receipt.prepared.sizeBytes, sha256: receipt.prepared.manifestHash.slice('sha256:'.length), entryTree: receipt.entryTree };
      const admittedCopy = await invoke('daemon.filesystem.copy', { kind: 'prepared_transfer', source, destination: input.destination,
        overwrite: input.overwrite, recursive: input.recursive }, input.destination.machineId, input.destination.serverId, input.signal);
      const copyApproval = ActionApprovalRequestCreatedResultSchema.safeParse(admittedCopy);
      if (copyApproval.success) return copyApproval.data;
      const accepted = FilesystemCopyOutputSchema.parse(admittedCopy);
      if (!accepted.success || !('status' in accepted) || accepted.status !== 'accepted') return accepted;
      copyReceipt = accepted;
      if (!('manifest' in accepted.prepared) || accepted.sourceId !== source.sourceId) throw new Error('Entry destination custody is unavailable');
      const imports = [{ transferId: receipt.entryTree.operationId, prepared: accepted.prepared.manifest }, ...accepted.prepared.blobs];
      if (imports.length !== payloads.length || new Set(imports.map(record => record.transferId)).size !== payloads.length) throw new Error('Entry import commitment changed');
      destinationCarrier = await openCopyCarrier('destination', { serverId: input.destination.serverId, targetMachineId: input.destination.machineId, signal: input.signal });
      const destinationFormat = selectTransferEnvelopeFormat();
      const destinationRoute = destinationCarrier;
      // Pre-validate every import commitment and envelope before launching bounded concurrent uploads.
      const preparedUploads = imports.map(record => {
        const sourcePath = sourceFiles.get(record.transferId);
        const descriptor = payloadByTransferId.get(record.transferId);
        if (!sourcePath || !descriptor || record.prepared.expectedSizeBytes !== descriptor.sizeBytes) throw new Error('Entry payload identity changed');
        const candidate = record.prepared.endpointCandidates[0];
        if (!candidate) throw new Error('Entry import endpoints are unavailable');
        const { finiteAdmission, request } = destinationRoute.bind(record.prepared.uploadId);
        const envelope = bindPreparedUploadEnvelope({ requiredFormat: destinationFormat, recipientPublicKeyBase64: record.prepared.recipientPublicKeyBase64,
          admission: finiteAdmission });
        if (envelope.format === 'unavailable') throw machineCarrierUnavailableError();
        return { record, sourcePath, endpoint: destinationRoute.endpoint(candidate.url), envelope, request };
      });
      const uploadAbort = new AbortController();
      const uploadSignal = input.signal ? AbortSignal.any([input.signal, uploadAbort.signal]) : uploadAbort.signal;
      let nextUploadIndex = 0;
      let firstUploadError: unknown;
      let hasUploadError = false;
      let firstUploadFailure: Extract<Awaited<ReturnType<typeof uploadPreparedFile>>, { success: false }> | undefined;
      const uploadWorkers = Math.min(ENTRY_TREE_PAYLOAD_CONCURRENCY, preparedUploads.length);
      await Promise.all(Array.from({ length: uploadWorkers }, async () => {
        while (!hasUploadError && !firstUploadFailure) {
          const index = nextUploadIndex++;
          if (index >= preparedUploads.length) return;
          const item = preparedUploads[index]!;
          const file = await open(item.sourcePath, 'r');
          try {
            const uploaded = await uploadPreparedFile({ file, prepared: item.record.prepared, endpoint: item.endpoint, signal: uploadSignal,
              envelope: item.envelope, request: item.request,
              abort: async () => await postJson(appendEndpoint(item.endpoint, 'abort'), undefined, undefined, 'POST', undefined, false, item.request) });
            if (!uploaded.success) {
              if (uploaded.errorCode === 'indeterminate') retainImports = true;
              if (!hasUploadError && !firstUploadFailure) {
                firstUploadFailure = uploaded;
                uploadAbort.abort();
              }
              return;
            }
          } catch (error) {
            // Cancelling the siblings can throw from their in-flight requests.
            if (!hasUploadError && (!firstUploadFailure || error instanceof CredentialRequestRedirectError)) {
              hasUploadError = true;
              firstUploadError = error;
              uploadAbort.abort();
            }
            return;
          } finally {
            await settleFilesystemTransferCleanup('daemon.filesystem.copy.cleanup.payload', () => file.close());
          }
        }
      }));
      if (hasUploadError) throw firstUploadError;
      if (firstUploadFailure) {
        if (firstUploadFailure.errorCode === TRANSFER_FINALIZE_RECOVERY_REQUIRED_ERROR_CODE) {
          // Entry apply requires every import to succeed, even if a sibling's reply was lost.
          retainImports = false;
          return withActionFailureDiagnostic({
            success: false as const,
            status: 'failed' as const,
            error: 'The copy failed before anything changed at the destination. The original is still there. Try the copy again.',
            errorCode: firstUploadFailure.errorCode,
          }, { phase: 'daemon.filesystem.copy', causeKind: 'native_failure', error: new Error(firstUploadFailure.error) });
        }
        return carryActionFailureDiagnostic({
          success: false,
          status: retainImports ? 'unknown' : input.signal?.aborted ? 'cancelled' : 'failed',
          error: firstUploadFailure.error ?? 'Entry payload upload failed',
          ...(firstUploadFailure.errorCode ? { errorCode: firstUploadFailure.errorCode } : {}),
        }, firstUploadFailure);
      }
      retainImports = true;
      const observed = ActionOperationGetV1ResponseSchema.parse(await invoke('action.operations.get', { serverId: input.destination.serverId,
        machineId: input.destination.machineId, operationId: accepted.operationId, waitForTerminal: true }, input.destination.machineId, input.destination.serverId, input.signal));
      if (observed.kind === 'not_found' || observed.operation.state === 'running' || observed.operation.state === 'accepted') return { success: false, status: 'unknown', error: 'Copy native outcome is unconfirmed', errorCode: 'indeterminate' };
      if (observed.operation.state === 'succeeded') return FilesystemCopyOutputSchema.parse(observed.operation.result);
      return withActionFailureCauseDiagnostic({ success: false, status: observed.operation.state === 'cancelled' ? 'cancelled' : 'failed',
        error: observed.operation.error?.error ?? 'Copy failed', errorCode: observed.operation.error?.errorCode ?? 'cancelled' },
        observed.operation.error, 'daemon.filesystem.copy');
    } catch (error) {
      if (error instanceof CredentialRequestRedirectError) throw error;
      const normalized = normalizeActionExecutorThrownError(error, 'daemon.filesystem.copy');
      return withActionFailureDiagnostic(withActionFailureCauseDiagnostic({ success: false, status: retainImports ? 'unknown' : input.signal?.aborted ? 'cancelled' : 'failed', error: normalized.error,
        ...(retainImports ? { errorCode: 'indeterminate' } : { errorCode: readTransferFailureCode(error) }) }, normalized, 'daemon.filesystem.copy'),
        { phase: 'daemon.filesystem.copy', causeKind: 'native_failure', error });
    } finally {
      try {
        if (sourceReceipt && !sourceClosed && sourceCarrier) {
          const candidate = sourceReceipt.prepared.endpointCandidates[0];
          if (candidate) await postJson(appendEndpoint(sourceCarrier.endpoint(candidate.url), 'complete'), {
            success: false, destinationId: sourceReceipt.destinationId, error: 'The containing copy did not complete',
            ...(input.signal?.aborted ? { errorCode: 'cancelled' } : {}),
          }, undefined, 'POST', candidate.authorizationToken, false, sourceCarrier.bind(sourceReceipt.prepared.transferId).request).catch(() => undefined);
        }
        if (copyReceipt && !retainImports) {
          const records = 'manifest' in copyReceipt.prepared ? [copyReceipt.prepared.manifest, ...copyReceipt.prepared.blobs.map(record => record.prepared)] : [copyReceipt.prepared];
          const carrier = destinationCarrier;
          if (carrier) await Promise.all(records.map(record => {
            const candidate = record.endpointCandidates[0];
            return candidate ? postJson(appendEndpoint(carrier.endpoint(candidate.url), 'abort'),
              undefined, undefined, 'POST', undefined, false, carrier.bind(record.uploadId).request).catch(() => undefined) : Promise.resolve();
          }));
        }
      } finally {
        await settleFilesystemTransferCleanup('daemon.filesystem.copy.cleanup.source_carrier', () => sourceCarrier?.close?.());
        await settleFilesystemTransferCleanup('daemon.filesystem.copy.cleanup.destination_carrier', () => destinationCarrier?.close?.());
        await settleFilesystemTransferCleanup('daemon.filesystem.copy.cleanup.staging',
          () => stagingDirectory && removeHappierTempDirAsync(stagingDirectory),
          'Private copy bytes may remain in the temporary directory');
      }
    }
  };
  return client;
}

async function uploadPreparedFile(input: Readonly<{ file: Awaited<ReturnType<typeof open>>;
  prepared: Extract<FilesystemUploadOutput, { success: true; status: 'accepted' }>['prepared']; endpoint: string; signal?: AbortSignal;
  envelope: TransferEnvelope;
  request?: typeof fetch;
  abort: (input: Readonly<{ uploadId: string }>) => Promise<unknown> }>) {
  const sender = createFiniteUploadSender(input.prepared, input.envelope.admission);
  return await uploadInChunks({ totalBytes: input.prepared.expectedSizeBytes, signal: input.signal,
    init: async () => ({ success: true, ...input.prepared }),
    readBytes: async (offset, length) => { const bytes = Buffer.alloc(length); const { bytesRead } = await input.file.read(bytes, 0, length, offset); return bytes.subarray(0, bytesRead); },
    prepareChunk: async ({ index, bytes }) => ({ index, ...await sender.prepareChunk(index, bytes) }),
    sendChunk: async (chunk, signal) => ChunkSchema.parse(await postJson(appendEndpoint(input.endpoint, `chunks/${chunk.index}`), { payloadBase64: chunk.payloadBase64, encryptedDataKeyEnvelopeBase64: chunk.encryptedDataKeyEnvelopeBase64 }, signal ?? undefined, 'PUT', undefined, false, input.request)),
    finalize: async (_, signal) => {
      const start = await sender.prepareFinalize();
      try { return FinalizeSchema.parse(await postJson(appendEndpoint(input.endpoint, 'finalize'), start, signal ?? undefined, 'POST', undefined, true, input.request)); }
      catch (error) {
        if (error instanceof CredentialRequestRedirectError) throw error;
        const normalized = normalizeActionExecutorThrownError(error, 'daemon.filesystem.upload');
        return withActionFailureDiagnostic(withActionFailureCauseDiagnostic({ success: false as const,
          error: 'Upload finalize outcome could not be confirmed', errorCode: 'indeterminate', keepSession: true }, normalized, 'daemon.filesystem.upload'),
          { phase: 'daemon.filesystem.upload', causeKind: 'native_failure', error });
      }
    }, retainUploadAfterFinalize: response => !response.success && response.keepSession === true, abort: input.abort });
}

function payloadEndpoint(endpoint: string, transferId: string): string {
  const url = new URL(endpoint); const index = url.pathname.lastIndexOf('/'); url.pathname = `${url.pathname.slice(0, index + 1)}${encodeDirectPeerTransferPathKey(transferId)}`; return url.toString();
}

function carrierUrl(endpoint: string, port: number): string {
  const url = new URL(endpoint);
  url.protocol = 'http:'; url.hostname = '127.0.0.1'; url.port = String(port);
  return url.toString();
}
function appendEndpoint(endpoint: string, suffix: string): string {
  const url = new URL(endpoint); url.pathname = `${url.pathname}/${suffix}`; return url.toString();
}
async function postJson(url: string, body?: unknown, signal?: AbortSignal, method = 'POST', token?: string, acceptFinalizeRefusal = false, request = fetchWithCredentialRedirectRefusal): Promise<unknown> {
  const response = await request(url, { method, headers: {
    ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...(token ? { authorization: `Bearer ${token}` } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }), ...(signal ? { signal } : {}) });
  const preCommitRefusal = acceptFinalizeRefusal && (response.status === 400 || response.status === 404 || response.status === 409);
  const recoveryRefusal = acceptFinalizeRefusal && response.status === 500;
  if (!response.ok && !preCommitRefusal && !recoveryRefusal) throw new Error(`Prepared transfer HTTP request failed (${response.status})`);
  const contentType = response.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase();
  if (contentType !== 'application/json') throw new Error('Prepared transfer response is not JSON');
  const decoded = await readJsonResponseWithBodyLimit({ response, maxBodyBytes: resolveDirectPeerTransferOpenBodyMaxBytes(),
    onInvalidJson: () => new Error('Prepared transfer response is invalid JSON'),
    onOverLimit: () => new Error('Prepared transfer response exceeds the canonical metadata budget') });
  if (recoveryRefusal) return DirectTransferImportFinalizeRecoveryFailureResponseSchema.parse(decoded);
  if (preCommitRefusal) {
    const failure = FinalizeSchema.parse(decoded);
    if (failure.success) throw new Error('Prepared transfer refusal returned a successful result');
    return { ...failure, error: 'Failed to finalize upload' };
  }
  return decoded;
}
