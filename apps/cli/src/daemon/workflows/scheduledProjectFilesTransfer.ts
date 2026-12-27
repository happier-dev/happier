import { constants } from 'node:fs';
import { access, stat } from 'node:fs/promises';
import { dirname } from 'node:path';

import { RpcError } from '@happier-dev/protocol/rpc/errorIdentity';
import { WORKFLOW_PROJECT_FILES_COPY_SOURCE_UNREADABLE_V1, WORKFLOW_PROJECT_FILES_COPY_UNAVAILABLE_V1 } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';
import type { OpenProjectInputV1 } from '@happier-dev/protocol/projects/openProjectV1';
import type { WorkspaceSyncSeedCarrierV1 } from '@happier-dev/protocol/socketRpc';
import { createDefaultWorkspaceContentPolicyV1, type WorkspaceContentPolicyV1 } from '@happier-dev/protocol/sessions/control/handoff/workspaceSyncSchemas';
import type { FiniteTransferRecipient } from '@happier-dev/transfers';

import type { DirectTransferServerLifecycle } from '@/machines/transfer/directTransferServerLifecycle';
import { requestDirectPeerTransferToFile } from '@/machines/transfer/directPeerTransport/requestTransfer';
import { publishWorkspaceSyncFileList } from '@/machines/transfer/prepareWorkspaceSyncSeedExport';
import { disposeTransferPayloadSource } from '@/machines/transfer/transferPayloadSource';
import type { ScmBackendRegistry } from '@/scm/registry';
import { runWithScmBackendRegistryLease } from '@/scm/scmBackendCatalog';
import { materializeWorkspaceExportArtifactsWithScmWorkspace } from '@/scm/workspace/workspaceExportMaterialization';
import { inspectWorkspaceLocationOutcome } from '@/scm/workspace/workspaceLocationInspection';
import { WorkspaceTransferSourcePathError } from '@/scm/workspace/workspaceTransferErrors';
import { createManagedSessionDirectories } from '@/session/creation/managedSessionDirectories';
import { selectWholeFolder } from '@/session/creation/prepareEnrolledSessionProjectFiles';
import { logger } from '@/ui/logger';
import { ensureProtectedLocalStateDirectory } from '@/utils/fs/protectedLocalState';
import { resolveCanonicalAbsolutePath } from '@/utils/path/expandHomeDirPath';
import { createDirectTransferCopy, fetchDirectTransferPayloadViaCarrier, parsePreparedDirectTransferExport } from '@/workspaces/sync/directTransferSeedClient';
import type { FiniteTransferMachineTunnel, WorkspaceSyncMachineTunnelOpenInput } from '@/workspaces/sync/workspaceSyncMachineCarrierStream';
import { createWorkspaceSyncSeedExport, materializeWorkspaceSyncSeedExport, resolveWorkspaceSyncSeedTransfer } from '@/workspaces/sync/workspaceSyncSeedTransfer';

function unreadableSourceFolder() {
  return new RpcError('Copy once could not read the source folder', WORKFLOW_PROJECT_FILES_COPY_SOURCE_UNREADABLE_V1);
}

async function readSourceFolderIdentity(path: string) {
  // Follow the selected folder just as the workspace exporter does.
  const [entry] = await Promise.all([stat(path, { bigint: true }), access(path, constants.R_OK | constants.X_OK)])
    .catch(() => { throw unreadableSourceFolder(); });
  if (!entry.isDirectory()) throw unreadableSourceFolder();
  return entry;
}

export function scheduledProjectFilesUnavailable(): Error {
  return Object.assign(new Error(WORKFLOW_PROJECT_FILES_COPY_UNAVAILABLE_V1), { code: WORKFLOW_PROJECT_FILES_COPY_UNAVAILABLE_V1 });
}

export type ScheduledProjectFilesOperand = Readonly<{
  source: OpenProjectInputV1;
  contentPolicy?: WorkspaceContentPolicyV1;
}>;

/** Read the source only after the finite ingress has admitted this exact operand and recipient. */
export async function publishAdmittedScheduledProjectFiles(input: ScheduledProjectFilesOperand & Readonly<{
  activeServerDir: string;
  operationId: string;
  lifecycle: Pick<DirectTransferServerLifecycle, 'publishTransferWhenReady'>;
  recipientPublicKeyBase64?: string;
  registry?: ScmBackendRegistry;
  signal?: AbortSignal;
}>) {
  if (input.source.source.kind !== 'folder') throw scheduledProjectFilesUnavailable();
  const path = resolveCanonicalAbsolutePath(input.source.source.path);
  if (!path) throw scheduledProjectFilesUnavailable();
  input.signal?.throwIfAborted();
  const sourceFolder = await readSourceFolderIdentity(path.path);
  const assertSameSourceFolder = async () => {
    const current = await readSourceFolderIdentity(path.path);
    if (sourceFolder.dev !== current.dev || sourceFolder.ino !== current.ino) throw unreadableSourceFolder();
  };
  const prepared = await runWithScmBackendRegistryLease(input.registry, async registry => {
    const location = await inspectWorkspaceLocationOutcome({ candidatePath: path.path, signal: input.signal, registry });
    const choice = { kind: 'copy_once' as const, contentPolicy: input.contentPolicy };
    const effective = location.kind === 'not_a_repository' ? selectWholeFolder(choice) : choice;
    input.signal?.throwIfAborted();
    return await createWorkspaceSyncSeedExport({
      operationId: input.operationId,
      activeServerDir: input.activeServerDir,
      sourcePath: path.path,
      workspaceTransfer: resolveWorkspaceSyncSeedTransfer(effective.contentPolicy ?? createDefaultWorkspaceContentPolicyV1()),
      registry,
    });
  }, { includeHostingProviders: false }).catch(async error => {
    input.signal?.throwIfAborted();
    if (error instanceof WorkspaceTransferSourcePathError) throw unreadableSourceFolder();
    await assertSameSourceFolder();
    throw error;
  });
  try {
    input.signal?.throwIfAborted();
    if (prepared.emptyAfterUnreadableSkips) throw unreadableSourceFolder();
    await assertSameSourceFolder();
  } catch (error) {
    await disposeTransferPayloadSource(prepared.payloadSource).catch(() => logger.warnLocalFile('[Workflow] Project copy export cleanup failed'));
    throw error;
  }
  return { success: true as const, ...await publishWorkspaceSyncFileList({
    lifecycle: input.lifecycle, operationId: input.operationId, prepared, recipientPublicKeyBase64: input.recipientPublicKeyBase64,
  }) };
}

/** The accepted Run records this directory. A different Run receives its own current snapshot. */
export async function receiveScheduledProjectFiles(input: Readonly<{
  runId: string;
  activeServerDir: string;
  operationId: string;
  sourceMachineId: string;
  receiverMachineId: string;
  recipient?: FiniteTransferRecipient;
  registry?: ScmBackendRegistry;
  request(carrierPublicKey: string): Promise<Readonly<{ result: unknown; carrier: WorkspaceSyncSeedCarrierV1 }>>;
  openTunnel(input: Extract<WorkspaceSyncMachineTunnelOpenInput, { flow: 'file_transfer' }>): Promise<FiniteTransferMachineTunnel>;
  signal?: AbortSignal;
}>): Promise<string> {
  const { signal, operationId } = input;
  let prepared: ReturnType<typeof parsePreparedDirectTransferExport> | undefined;
  const tunnel = await input.openTunnel({
    flow: 'file_transfer',
    sourceMachineId: input.receiverMachineId,
    targetMachineId: input.sourceMachineId,
    signal,
    prepareAdmittedFiniteTransfer: async publicKey => {
      const { result, carrier } = await input.request(publicKey);
      prepared = parsePreparedDirectTransferExport({
        raw: result, expectedTransferId: operationId, createInvalidError: scheduledProjectFilesUnavailable,
      });
      return carrier;
    },
  });
  try {
    if (!prepared) throw scheduledProjectFilesUnavailable();
    const exportPublication = prepared;
    const copy = createDirectTransferCopy({
      sourceCandidate: exportPublication.sourceCandidate, sourceMachineId: input.sourceMachineId,
      localMachineId: input.receiverMachineId, issuedTunnel: tunnel,
    });
    const { directory } = createManagedSessionDirectories({ activeServerDir: input.activeServerDir }).prepareForCreation({
      sessionCreationTag: JSON.stringify(['workflow-project-files', input.runId]),
    });
    await ensureProtectedLocalStateDirectory(dirname(directory), { authority: 'owned' });
    const custody = await materializeWorkspaceSyncSeedExport({
      operationId, targetPath: directory, signal,
      requestPayload: request => fetchDirectTransferPayloadViaCarrier({
        ...request, copy, prepared: exportPublication, recipient: input.recipient, requireCommitment: true,
        createInvalidCommitmentError: scheduledProjectFilesUnavailable,
        fetchPayloadFile: ({ envelope, ...request }) => {
          if (!envelope) throw scheduledProjectFilesUnavailable();
          return requestDirectPeerTransferToFile({ ...request, envelope });
        },
      }),
      materializeWorkspaceExportArtifacts: request => materializeWorkspaceExportArtifactsWithScmWorkspace({ ...request, registry: input.registry }),
    });
    try {
      signal?.throwIfAborted();
      await custody.bindPromotedTarget();
      await custody.commit();
    } catch (error) {
      await custody.abort().catch(() => logger.warnLocalFile('[Workflow] Project copy rollback failed'));
      throw error;
    }
    return directory;
  } finally {
    await tunnel.close().catch(() => logger.warnLocalFile('[Workflow] Project copy carrier cleanup failed'));
  }
}
