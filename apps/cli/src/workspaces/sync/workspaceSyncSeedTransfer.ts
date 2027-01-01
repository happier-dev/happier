import { isDeepStrictEqual } from 'node:util';
import { readSessionCopyAdmissionV1 } from '@happier-dev/protocol/workspaces/workspaceSyncAdmissionV1';
import type { RpcHandlerContext } from '@/api/rpc/types';
import type { WorkspaceSyncSeedCarrierV1 } from '@happier-dev/protocol/socketRpc';
import { WorkspaceSyncTargetRoutingV1Schema } from '@happier-dev/protocol/rpc/socketWorkspaceSyncRoutingV1';
import type { WorkspaceSyncResolutionExportPrepareV1, WorkspaceSyncSeedExportPrepareV1 } from '@happier-dev/protocol/sessions/control/handoff/workspaceSyncSchemas';
import type { FiniteTransferMachineTunnel, WorkspaceSyncMachineTunnelOpen } from './workspaceSyncMachineCarrierStream';

import { readMachineActionRpcResult } from '@happier-dev/protocol/actions/executor/actionFailureEnvelope';
import { projectActionFailureCauseV1, readActionErrorCodeV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { redactBugReportSensitiveText } from '@happier-dev/protocol/bugs/reports/redaction';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ActionOperationProgressUpdate } from '@/daemon/actionOperations/actionOperationTypes';
import type { PinnedUnixDirectoryAccess } from '@/utils/fs/unixPathAccess';

import { WorkspaceManifestSchema, WorkspaceManifestRelativePathSchema, type WorkspaceManifest } from '@happier-dev/protocol/workspaces/manifestSchema';
import type { WorkspaceContentPolicyV1 } from '@happier-dev/protocol';
import type { ScmBackendRegistry } from '@/scm/registry';
import type { ScmWorkspaceIntegrationWorkspaceExportArtifacts } from '@/scm/workspace/workspaceExportArtifacts';
import type { ScmWorkspaceIntegrationWorkspaceTransferRequestInput } from '@/scm/workspace/workspaceTransfer';
import type { WorkspaceExportBlobProvider } from '@/scm/workspace/workspaceExportStaging/stageWorkspaceEntries';
import type {
  WorkspaceExportMaterializationCustody,
  WorkspaceTargetMaterializationFence,
} from '@/scm/workspace/workspaceExportMaterialization';
import type { WorkspaceMaterializedEntryAccess } from '@/scm/workspace/workspaceExportStaging/promoteStagedWorkspace';
import type { DirectPeerOnDemandTransferScope } from '@/machines/transfer/directPeerTransport';
import {
  createBufferTransferPayloadSource,
  createFileTransferPayloadSource,
  resolveTransferPayloadManifestHash,
  resolveTransferPayloadSizeBytes,
  type TransferPayloadSource,
} from '@/machines/transfer/transferPayloadSource';
import type { TransferPayloadFileResult } from '@/machines/transfer/transferPayloadFileSink';
import { logger } from '@/ui/logger';
import { mapWithConcurrency } from '@/utils/async/mapWithConcurrency';
import { ensureProtectedLocalStateDirectory } from '@/utils/fs/protectedLocalState';
import { daemonWorkspaceSyncSeedStagingRoot } from './workspaceSyncSeedStaging';

// One receive plus one lookahead. Each keeps at most one chunk request and
// staging sink active, independent of the number of files on the control channel.
const SEED_BLOB_PIPELINE_WIDTH = 2;

type WorkspaceSyncSeedEnvelopeV1 = Readonly<{
  v: 1;
  workspaceExportArtifacts: ScmWorkspaceIntegrationWorkspaceExportArtifacts;
  blobTransferIds: Readonly<Record<string, string>>;
}>;

/** Emitted at the actual seed effect; the containing Action owns its terminal outcome. */
export function workspaceSyncSeedCopyProgress(sizeBytes?: number): ActionOperationProgressUpdate {
  return { phase: 'project_files_copy',
    label: sizeBytes === undefined ? 'Copying project files'
      : `Copying project files · ${sizeBytes.toLocaleString('en-US')} bytes` };
}

export { decodeWorkspaceSyncSeedBaseline, encodeWorkspaceSyncSeedBaseline } from './workspaceSyncSeedBaseline';

const WORKSPACE_SYNC_SEED_MATERIALIZATION_NAMING = {
  siblingCopySuffixBase: 'happier-sync-seed',
  backupDirectoryPrefix: '.happier-sync-backup',
  stagingIdPrefix: 'workspace-sync-seed',
} as const;

/** A sealed copy uses the seed admitted by its Project Open or Session start. */
export function isSharedProjectSourceSeed(
  selection: WorkspaceContentPolicyV1['selection'],
  context: RpcHandlerContext | undefined,
): boolean {
  const binding = context?.callerInputAuthorization?.binding;
  const source = context?.workspaceSyncSourceWriterTargetRouting?.source ?? context?.workspaceSyncSourceRouting;
  const admission = source?.sourceContext?.machineAdmission;
  if (!binding || source?.phase !== 'prepare' || source.sourceMachineId === binding.machineId || !admission) return false;
  const sessionCopy = readSessionCopyAdmissionV1(binding);
  if (sessionCopy) return source.operationId === binding.requestId
    && source.sourceMachineId === sessionCopy.source.machineId && isDeepStrictEqual(admission, sessionCopy.source);
  return selection === 'all_files' && binding.actionId === 'projects.open' && admission.actorAccountId !== admission.custodianAccountId;
}

/** One content-policy projection for enrolled copy_once and managed Session seeds. */
export function resolveWorkspaceSyncSeedTransfer(
  contentPolicy: Pick<WorkspaceContentPolicyV1, 'selection' | 'extraIncludePatterns' | 'extraIgnorePatterns' | 'contentOnly'>,
  exclusionCandidates?: readonly string[],
): ScmWorkspaceIntegrationWorkspaceTransferRequestInput {
  const ignoredIncludeGlobs = [...contentPolicy.extraIncludePatterns];
  return {
    includeIgnoredMode: ignoredIncludeGlobs.length > 0 ? 'include_selected' as const : 'exclude' as const,
    ignoredIncludeGlobs,
    ...(exclusionCandidates ? { exclusionCandidates } : {}),
    ...(contentPolicy.selection === 'all_files' ? { includeAllIgnored: true } : {}),
    extraIgnorePatterns: [...contentPolicy.extraIgnorePatterns],
    ...(contentPolicy.contentOnly ? { contentOnly: true as const } : {}),
  };
}

/** Preserve SOURCE refusals before either receiver parses the successful seed descriptor. */
export function assertWorkspaceSyncSeedExportSucceeded(response: unknown): void {
  readMachineActionRpcResult(response);
  if (!response || typeof response !== 'object' || !('success' in response) || response.success !== false) return;
  readMachineActionRpcResult({
    error: redactBugReportSensitiveText('error' in response && typeof response.error === 'string'
      ? response.error : 'Workspace source seed export failed'),
    errorCode: readActionErrorCodeV1(response) ?? 'action_failed',
    // Without a seed the target has written nothing, so this is a definite failure.
    effectAttempted: false,
    failureCause: projectActionFailureCauseV1(response, 'workspace.seed.export', { allowUnknownErrorCode: true }),
  });
}

/** The computer that holds the chosen version did answer: its refusal keeps its reason and never reads as a computer that is offline. */
export function assertWorkspaceSyncResolutionExportSucceeded(response: unknown): void {
  if (response && typeof response === 'object' && 'success' in response && response.success === true) return;
  const code = readActionErrorCodeV1(response);
  const reason = response && typeof response === 'object' && 'error' in response && typeof response.error === 'string'
    ? `: ${redactBugReportSensitiveText(response.error)}` : '';
  throw Object.assign(new Error(`The computer with the chosen version did not hand it over${reason}`),
    code && code !== 'peer_unavailable' && code !== 'agent_unavailable' ? { code } : {});
}

/** The caller's half of the key Home binds a carrier to, and where that carrier arrives. */
export type WorkspaceSyncSeedCarrierRequest = Readonly<{ publicKey: string; onGranted: (carrier: WorkspaceSyncSeedCarrierV1) => void }>;

export type CallWorkspaceSyncSeedExport = (descriptor: Readonly<{
  machineId: string;
  request: WorkspaceSyncSeedExportPrepareV1 | WorkspaceSyncResolutionExportPrepareV1;
  signal?: AbortSignal;
  carrier?: WorkspaceSyncSeedCarrierRequest;
}>, context: RpcHandlerContext) => Promise<unknown>;

/** Project the admitted writer-target phase for target custody and its reverse seed. */
export function projectWorkspaceSyncWriterTargetContext<C extends RpcHandlerContext | undefined>(
  context: C,
  localMachineId: string,
): C {
  if (!context || context.workspaceSyncTargetRouting || !context.machineAdmission) return context;
  const writerTarget = context.workspaceSyncSourceWriterTargetRouting;
  if (writerTarget?.target.targetMachineId !== localMachineId) return context;
  return { ...context, workspaceSyncTargetRouting: WorkspaceSyncTargetRoutingV1Schema.parse({
    ...writerTarget.target,
    targetContext: { ...writerTarget.source.sourceContext, machineAdmission: context.machineAdmission },
  }) };
}

/** The installed TARGET uses its admitted SOURCE export to open the reverse carrier. */
export async function prepareSignedWorkspaceSyncSeed(input: Readonly<{
  sourceMachineId: string;
  request: WorkspaceSyncSeedExportPrepareV1 | WorkspaceSyncResolutionExportPrepareV1;
  context: RpcHandlerContext;
  callExport: CallWorkspaceSyncSeedExport;
  openTunnel: WorkspaceSyncMachineTunnelOpen | undefined;
  signal?: AbortSignal;
}>): Promise<Readonly<{ result: unknown; tunnel?: FiniteTransferMachineTunnel }>> {
  const descriptor = { machineId: input.sourceMachineId, request: input.request,
    ...(input.signal ? { signal: input.signal } : {}) };
  const context = projectWorkspaceSyncWriterTargetContext(input.context, input.request.targetMachineId);
  const source = context.workspaceSyncSourceWriterTargetRouting;
  const target = context.workspaceSyncTargetRouting;
  if (input.sourceMachineId === input.request.targetMachineId || !source || !target
    || (source.sourceWriter.machineId === source.source.sourceMachineId
      && source.source.sourceContext.machineAdmission.custodianAccountId === target.targetContext.machineAdmission.custodianAccountId)) {
    return { result: await input.callExport(descriptor, context) };
  }
  return await prepareAdmittedWorkspaceSyncTransfer({ ...input, callExport: carrier => input.callExport({ ...descriptor, carrier }, context) });
}

/** One admitted export at another computer, and the carrier Home grants with its answer. The receiver opens it. */
export async function prepareAdmittedWorkspaceSyncTransfer(input: Readonly<{
  sourceMachineId: string;
  request: WorkspaceSyncSeedExportPrepareV1 | WorkspaceSyncResolutionExportPrepareV1;
  callExport: (carrier: WorkspaceSyncSeedCarrierRequest) => Promise<unknown>;
  openTunnel: WorkspaceSyncMachineTunnelOpen | undefined;
  signal?: AbortSignal;
}>): Promise<Readonly<{ result: unknown; tunnel: FiniteTransferMachineTunnel }>> {
  if (!input.openTunnel) throw Object.assign(new Error('Workspace seed carrier is unavailable'), { code: 'peer_unavailable' });
  let result: unknown;
  const tunnel = await input.openTunnel({
    flow: 'file_transfer',
    operationId: input.request.operationId,
    sourceMachineId: input.request.targetMachineId,
    targetMachineId: input.sourceMachineId,
    ...(input.signal ? { signal: input.signal } : {}),
    prepareAdmittedFiniteTransfer: async publicKey => {
      let grant: WorkspaceSyncSeedCarrierV1 | undefined;
      result = await input.callExport({ publicKey, onGranted: value => { grant = value; } });
      if (input.request.t === 'workspace_sync_resolution_v1') assertWorkspaceSyncResolutionExportSucceeded(result);
      else assertWorkspaceSyncSeedExportSucceeded(result);
      if (!result || typeof result !== 'object' || !('transferId' in result) || result.transferId !== input.request.operationId) {
        throw Object.assign(new Error('Workspace seed export does not match the admitted operation'), { code: 'peer_unavailable' });
      }
      return grant;
    },
  });
  return { result, tunnel };
}

function blobTransferId(operationId: string, digest: string): string {
  return `${operationId}:blob:${createHash('sha256').update(digest).digest('hex')}`;
}

export async function createWorkspaceSyncSeedExport(input: Readonly<{
  operationId: string;
  activeServerDir: string;
  sourcePath: string;
  workspaceTransfer: ScmWorkspaceIntegrationWorkspaceTransferRequestInput;
  registry?: ScmBackendRegistry;
}>): Promise<Readonly<{
  payloadSource: ReturnType<typeof createBufferTransferPayloadSource>;
  onDemandScope: Omit<DirectPeerOnDemandTransferScope, 'resolvePayloadSourceOnOpen'> & Readonly<{
    resolvePayloadSourceOnOpen(input: Parameters<DirectPeerOnDemandTransferScope['resolvePayloadSourceOnOpen']>[0]):
      Promise<TransferPayloadSource>;
  }>;
  blobTransferIds: readonly string[];
  excludedPaths?: readonly string[];
  emptyAfterUnreadableSkips: boolean;
}>> {
  const source = (await import('@/workspaces/source/workspaceSource')).currentWorkspaceSource();
  const built = await (await import('@/scm/workspace/workspaceTransferResolution')).buildWorkspaceExportArtifactsWithBlobProviderFromWorkspaceIntegration(input);
  const sizeByDigest = new Map(built.workspaceExportArtifacts.manifest.entries.flatMap(entry =>
    entry.kind === 'file' ? [[entry.digest, entry.sizeBytes] as const] : []));
  const digests = [...new Set(built.workspaceExportArtifacts.manifest.entries.flatMap((entry) => (
    entry.kind === 'file' ? [entry.digest] : []
  )))];
  const transferIdByDigest = new Map(digests.map((digest) => [digest, blobTransferId(input.operationId, digest)]));
  const digestByTransferId = new Map([...transferIdByDigest].map(([digest, transferId]) => [transferId, digest]));
  const envelope: WorkspaceSyncSeedEnvelopeV1 = {
    v: 1,
    workspaceExportArtifacts: built.workspaceExportArtifacts,
    blobTransferIds: Object.fromEntries(transferIdByDigest),
  };
  const bufferSource = createBufferTransferPayloadSource(Buffer.from(JSON.stringify(envelope), 'utf8'));
  return {
    blobTransferIds: [...digestByTransferId.keys()],
    emptyAfterUnreadableSkips: built.emptyAfterUnreadableSkips,
    ...(built.workspaceExportArtifacts.excludedPaths ? { excludedPaths: built.workspaceExportArtifacts.excludedPaths } : {}),
    payloadSource: built.blobProvider?.dispose ? { ...bufferSource, dispose: () => built.blobProvider?.dispose?.() } : bufferSource,
    onDemandScope: {
      allowTransferId: (transferId) => digestByTransferId.has(transferId),
      maxResolvedTransfers: digests.length,
      resolvePayloadSourceOnOpen: async ({ transferId }) => {
        const digest = digestByTransferId.get(transferId);
        const filePath = digest ? built.blobProvider?.getBlobFilePath(digest) : null;
        if (!digest || !filePath) throw new Error('Workspace sync seed blob is not authorized');
        if (source.kind === 'target') {
          let opened: ReturnType<typeof source.open> | undefined;
          return {
            kind: 'native', sizeBytes: sizeByDigest.get(digest)!, manifestHash: digest,
            readChunk: async ({ offset, length }) => {
              const file = await (opened ??= source.open(filePath, { noFollow: true }));
              const bytes = Buffer.alloc(length);
              const result = await file.read(bytes, 0, length, offset);
              return bytes.subarray(0, result.bytesRead);
            },
            dispose: async () => {
              try { if (opened) await (await opened).close(); }
              finally { await built.blobProvider?.disposeBlobFilePath?.(digest); }
            },
          };
        }
        return createFileTransferPayloadSource({
          filePath,
          manifestHash: digest,
          ...(built.blobProvider?.disposeBlobFilePath
            ? { dispose: async () => await built.blobProvider?.disposeBlobFilePath?.(digest) }
            : {}),
        });
      },
    },
  };
}

/** Serves a seed its source member built in the member's own process: the daemon holds the
 * envelope and forwards each blob chunk read to that process, so it opens no member path. */
export function createMemberWorkspaceSyncSeedExport(input: Readonly<{
  operationId: string;
  envelope: Uint8Array;
  readBlob(request: Readonly<{ transferId: string; offset: number; length: number }>): Promise<Uint8Array>;
  dispose?: () => Promise<void> | void;
}>): Readonly<{ payloadSource: TransferPayloadSource; onDemandScope: DirectPeerOnDemandTransferScope }> {
  const payload = Buffer.from(input.envelope);
  const envelope = parseEnvelope(payload, input.operationId);
  const sizeByDigest = new Map(envelope.workspaceExportArtifacts.manifest.entries.flatMap((entry) => (
    entry.kind === 'file' ? [[entry.digest, entry.sizeBytes] as const] : [])));
  const digestByTransferId = new Map(Object.entries(envelope.blobTransferIds).map(([digest, transferId]) => [transferId, digest]));
  const bufferSource = createBufferTransferPayloadSource(payload);
  return {
    payloadSource: input.dispose ? { ...bufferSource, dispose: input.dispose } : bufferSource,
    onDemandScope: {
      allowTransferId: (transferId) => digestByTransferId.has(transferId),
      maxResolvedTransfers: digestByTransferId.size,
      resolvePayloadSourceOnOpen: async ({ transferId }) => {
        const digest = digestByTransferId.get(transferId);
        const sizeBytes = digest === undefined ? undefined : sizeByDigest.get(digest);
        if (digest === undefined || sizeBytes === undefined) throw new Error('Workspace sync seed blob is not authorized');
        // A file blob's manifest digest is the sha256 transfer manifest hash of its bytes.
        return { kind: 'native', sizeBytes, manifestHash: digest,
          readChunk: async (range) => Buffer.from(await input.readBlob({ transferId, ...range })) };
      },
    },
  };
}

export async function materializeLocalWorkspaceSyncSeed(input: Readonly<{
  operationId: string;
  activeServerDir: string;
  sourcePath: string;
  targetPath: string;
  prepareEntryAccess?: WorkspaceMaterializedEntryAccess;
  pinnedTargetParent?: PinnedUnixDirectoryAccess;
  workspaceTransfer: ScmWorkspaceIntegrationWorkspaceTransferRequestInput;
  materializationReceiptPath?: string;
  originalTargetExists?: boolean;
  targetFence?: WorkspaceTargetMaterializationFence;
  registry?: ScmBackendRegistry;
  signal?: AbortSignal;
}>): Promise<WorkspaceExportMaterializationCustody & Readonly<{ manifest: WorkspaceManifest; excludedPaths?: readonly string[] }>> {
  const signal = input.signal;
  signal?.throwIfAborted();
  const built = await (await import('@/scm/workspace/workspaceTransferResolution')).buildWorkspaceExportArtifactsWithBlobProviderFromWorkspaceIntegration(input);
  try {
    signal?.throwIfAborted();
    const materialized = await (await import('@/scm/workspace/workspaceExportMaterialization')).materializeWorkspaceExportArtifactsWithScmWorkspace({
      workspaceExportArtifacts: built.workspaceExportArtifacts,
      targetPath: input.targetPath,
      prepareEntryAccess: input.prepareEntryAccess,
      pinnedTargetParent: input.pinnedTargetParent,
      conflictPolicy: 'replace_existing',
      blobProvider: built.blobProvider ?? { getBlobFilePath: () => undefined },
      naming: WORKSPACE_SYNC_SEED_MATERIALIZATION_NAMING,
      ...(input.registry ? { registry: input.registry } : {}),
      sourcePath: input.sourcePath,
      ...(input.materializationReceiptPath ? { materializationReceiptPath: input.materializationReceiptPath } : {}),
      ...(input.originalTargetExists === undefined ? {} : { originalTargetExists: input.originalTargetExists }),
      ...(input.targetFence ? { targetFence: input.targetFence } : {}),
      ...(signal ? { assertCanContinue: async () => signal.throwIfAborted() } : {}),
    });
    return { ...materialized.custody, get receipt() { return materialized.custody.receipt; },
      manifest: built.workspaceExportArtifacts.manifest,
      ...(built.workspaceExportArtifacts.excludedPaths ? { excludedPaths: built.workspaceExportArtifacts.excludedPaths } : {}) };
  } finally {
    await built.blobProvider?.dispose?.();
  }
}

function parseEnvelope(raw: Buffer, operationId: string): WorkspaceSyncSeedEnvelopeV1 {
  let value: unknown;
  try { value = JSON.parse(raw.toString('utf8')) as unknown; } catch { throw new Error('Workspace sync seed manifest is malformed'); }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Workspace sync seed manifest is malformed');
  const record = value as Record<string, unknown>;
  if (record.v !== 1 || !record.workspaceExportArtifacts || typeof record.workspaceExportArtifacts !== 'object'
    || !record.blobTransferIds || typeof record.blobTransferIds !== 'object' || Array.isArray(record.blobTransferIds)) {
    throw new Error('Workspace sync seed manifest is malformed');
  }
  const artifacts = record.workspaceExportArtifacts as Record<string, unknown>;
  const manifest = WorkspaceManifestSchema.parse(artifacts.manifest);
  const excludedPaths = artifacts.excludedPaths;
  if (excludedPaths !== undefined && !Array.isArray(excludedPaths)) throw new Error('Workspace sync seed exclusions are malformed');
  const parsedExcludedPaths = excludedPaths?.map(path => WorkspaceManifestRelativePathSchema.parse(path));
  const metadata = artifacts.workspaceIntegrationMetadata;
  if (metadata !== undefined && (!metadata || typeof metadata !== 'object' || Array.isArray(metadata))) {
    throw new Error('Workspace sync seed metadata is malformed');
  }
  const allowedDigests = new Set(manifest.entries.flatMap((entry) => entry.kind === 'file' ? [entry.digest] : []));
  const ids = record.blobTransferIds as Record<string, unknown>;
  if (Object.keys(ids).length !== allowedDigests.size) throw new Error('Workspace sync seed blob index is incomplete');
  const parsedIds = Object.fromEntries(Array.from(allowedDigests, digest => {
    const transferId = ids[digest];
    if (transferId !== blobTransferId(operationId, digest)) throw new Error('Workspace sync seed blob index is malformed');
    return [digest, transferId];
  }));
  return {
    v: 1,
    workspaceExportArtifacts: {
      manifest,
      ...(parsedExcludedPaths ? { excludedPaths: parsedExcludedPaths } : {}),
      ...(metadata ? { workspaceIntegrationMetadata: metadata as Readonly<Record<string, unknown>> } : {}),
    },
    blobTransferIds: parsedIds,
  };
}

export async function materializeWorkspaceSyncSeedExport(input: Readonly<{
  operationId: string;
  targetPath: string;
  daemonLifecycleDir?: string;
  signal?: AbortSignal;
  materializationReceiptPath?: string;
  originalTargetExists?: boolean;
  targetFence?: WorkspaceTargetMaterializationFence;
  requestPayload(request: Readonly<{
    transferId: string;
    destinationPath: string;
    expectedSizeBytes?: number;
    expectedManifestHash?: string;
    signal: AbortSignal;
  }>): Promise<void | Pick<TransferPayloadFileResult, 'sizeBytes' | 'manifestHash'>>;
  materializeWorkspaceExportArtifacts(request: Readonly<{
    workspaceExportArtifacts: ScmWorkspaceIntegrationWorkspaceExportArtifacts;
    targetPath: string;
    conflictPolicy: 'replace_existing';
    blobProvider: WorkspaceExportBlobProvider;
    naming: Readonly<{ siblingCopySuffixBase: string; backupDirectoryPrefix: string; stagingIdPrefix: string }>;
    materializationReceiptPath?: string;
    originalTargetExists?: boolean;
    targetFence?: WorkspaceTargetMaterializationFence;
    assertCanContinue?: () => Promise<void>;
  }>): Promise<Readonly<{ targetPath: string; custody: WorkspaceExportMaterializationCustody }>>;
}>): Promise<WorkspaceExportMaterializationCustody & Readonly<{ manifest: WorkspaceManifest; excludedPaths?: readonly string[] }>> {
  const failure = new AbortController();
  const signal = input.signal ? AbortSignal.any([input.signal, failure.signal]) : failure.signal;
  signal.throwIfAborted();
  const stagingRoot = input.daemonLifecycleDir ? daemonWorkspaceSyncSeedStagingRoot(input.daemonLifecycleDir) : tmpdir();
  if (input.daemonLifecycleDir) await ensureProtectedLocalStateDirectory(stagingRoot);
  const operationDirectory = await mkdtemp(join(stagingRoot, 'happier-workspace-sync-seed-'));
  try {
    const manifestPath = join(operationDirectory, 'manifest.json');
    signal.throwIfAborted();
    await input.requestPayload({ transferId: input.operationId, destinationPath: manifestPath, signal });
    signal.throwIfAborted();
    const envelope = parseEnvelope(await readFile(manifestPath, { signal }), input.operationId);
    const sizeByDigest = new Map<string, number>();
    for (const entry of envelope.workspaceExportArtifacts.manifest.entries) {
      if (entry.kind !== 'file') continue;
      const previousSize = sizeByDigest.get(entry.digest);
      if (previousSize !== undefined && previousSize !== entry.sizeBytes) {
        throw new Error('Workspace sync seed blob integrity mismatch');
      }
      sizeByDigest.set(entry.digest, entry.sizeBytes);
    }
    const blobPaths = new Map(await mapWithConcurrency(Object.entries(envelope.blobTransferIds), SEED_BLOB_PIPELINE_WIDTH,
      async ([digest, transferId]) => {
        try {
          const destinationPath = join(operationDirectory, createHash('sha256').update(digest).digest('hex'));
          const expectedSizeBytes = sizeByDigest.get(digest)!;
          const written = await input.requestPayload({
            transferId, destinationPath, expectedSizeBytes, expectedManifestHash: digest, signal,
          });
          signal.throwIfAborted();
          // A verified sink already hashed the bytes. File-only receivers supply
          // their commitment from the private staged file before it can be used.
          const file = createFileTransferPayloadSource({ filePath: destinationPath });
          const sizeBytes = written?.sizeBytes ?? await resolveTransferPayloadSizeBytes(file);
          if (sizeBytes !== expectedSizeBytes
            || (written?.manifestHash ?? await resolveTransferPayloadManifestHash(file)) !== digest) {
            throw new Error('Workspace sync seed blob integrity mismatch');
          }
          return [digest, destinationPath] as const;
        } catch (error) {
          // Stop the sibling now. The concurrency owner joins it before cleanup.
          failure.abort(error);
          signal.throwIfAborted();
          throw error;
        }
      }, { signal }));
    signal.throwIfAborted();
    const materialized = await input.materializeWorkspaceExportArtifacts({
      workspaceExportArtifacts: envelope.workspaceExportArtifacts,
      targetPath: input.targetPath,
      conflictPolicy: 'replace_existing',
      blobProvider: { getBlobFilePath: (digest) => blobPaths.get(digest) },
      naming: WORKSPACE_SYNC_SEED_MATERIALIZATION_NAMING,
      ...(input.materializationReceiptPath ? { materializationReceiptPath: input.materializationReceiptPath } : {}),
      ...(input.originalTargetExists === undefined ? {} : { originalTargetExists: input.originalTargetExists }),
      ...(input.targetFence ? { targetFence: input.targetFence } : {}),
      ...(input.signal ? { assertCanContinue: async () => signal.throwIfAborted() } : {}),
    });
    return { ...materialized.custody, get receipt() { return materialized.custody.receipt; },
      manifest: envelope.workspaceExportArtifacts.manifest,
      ...(envelope.workspaceExportArtifacts.excludedPaths ? { excludedPaths: envelope.workspaceExportArtifacts.excludedPaths } : {}) };
  } catch (error) {
    failure.abort(error);
    throw error;
  } finally {
    await rm(operationDirectory, { recursive: true, force: true }).catch(() => {
      logger.warnLocalFile('[Workspace Sync] Seed staging cleanup failed');
    });
  }
}
