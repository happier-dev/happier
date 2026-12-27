import {
  type SessionHandoffPrepareTargetRequest,
  type SessionHandoffStatus,
} from '@happier-dev/protocol';

import {
  createSessionHandoffPrepareTargetJobStore,
  type SessionHandoffPrepareTargetJobRecordV2,
} from '../../../session/handoff/prepare/sessionHandoffPrepareTargetJobStore';
import { createSessionHandoffSourceExportStore } from '../../../session/handoff/state/sessionHandoffSourceExportStore';

import {
  buildPrepareJobId,
  buildPrepareJobRecord,
  buildPreparePendingStatus,
  isTerminalHandoffStatus,
  readPersistedPrepareJob,
} from './prepareTargetState';
import { logger } from '@/ui/logger';
import { isCanonicalAbsolutePathInsideRoot } from '@/utils/path/expandHomeDirPath';
import { privateProjectCheckoutRefusal } from '@/workspaces/activation/privateProjectCheckout';
import { runSessionHandoffPrepareTargetJob } from './prepareTargetRunJob';
import {
  resolvePrepareTargetResponse,
  type SessionHandoffPrepareTargetErrorResponse,
  type SessionHandoffPrepareTargetResponse,
} from './prepareTargetResponse';
import type { SessionHandoffRuntimeConfig } from './runtimeConfig';

type SessionHandoffPrepareTargetJobStore = ReturnType<typeof createSessionHandoffPrepareTargetJobStore>;
type SessionHandoffSourceExportStore = ReturnType<typeof createSessionHandoffSourceExportStore>;
type SessionHandoffPrepareTargetJobInput = Parameters<typeof runSessionHandoffPrepareTargetJob>[0];

type SessionHandoffPrepareTargetBootstrapResponse = Readonly<{
  kind: 'response';
  response: SessionHandoffPrepareTargetResponse | SessionHandoffPrepareTargetErrorResponse;
}>;

type SessionHandoffPrepareTargetBootstrapRun = Readonly<{
  kind: 'bootstrap';
  jobId: string;
  pendingStatus: SessionHandoffStatus;
}>;

export type SessionHandoffPrepareTargetBootstrapResult =
  | SessionHandoffPrepareTargetBootstrapResponse
  | SessionHandoffPrepareTargetBootstrapRun;

export type ResolvePrepareTargetBootstrapInput = Readonly<{
  request: SessionHandoffPrepareTargetRequest;
  acceptedResumeJobId?: string;
  prepareTargetAuthorization?: SessionHandoffPrepareTargetJobRecordV2['prepareTargetAuthorization'];
  prepareJobStore: SessionHandoffPrepareTargetJobStore;
  sourceExportStore: SessionHandoffSourceExportStore;
  activePrepareJobs: Map<string, Promise<void>>;
  prepareTargetJobLeaseOwnerId: string;
  runtimeConfig: SessionHandoffRuntimeConfig;
  acquirePayloadTransport?: SessionHandoffPrepareTargetJobInput['acquirePayloadTransport'];
  importSessionBundle: SessionHandoffPrepareTargetJobInput['importSessionBundle'];
  resolveExistingSessionState?: SessionHandoffPrepareTargetJobInput['resolveExistingSessionState'];
  prepareManagedDirectoryPlacement?: (request: SessionHandoffPrepareTargetRequest) => Promise<SessionHandoffPrepareTargetJobInput['managedDirectoryPayloadPlacement']>;
  readImportRefusal?: SessionHandoffPrepareTargetJobInput['readImportRefusal'];
  /** Ingress-bound member import. The placement owner refuses a guest without a member identity. */
  prepareMemberImport?: () => Promise<SessionHandoffPrepareTargetJobInput['memberImport']>;
}>;

export async function resolvePrepareTargetResponseAfterBootstrap(input: Readonly<{
  handoffId: string;
  bootstrap: SessionHandoffPrepareTargetBootstrapResult;
  prepareJobStore: SessionHandoffPrepareTargetJobStore;
}>): Promise<SessionHandoffPrepareTargetResponse | SessionHandoffPrepareTargetErrorResponse> {
  if (input.bootstrap.kind === 'response') {
    return input.bootstrap.response;
  }

  return resolvePrepareTargetResponse({
    handoffId: input.handoffId,
    jobId: input.bootstrap.jobId,
    pendingStatus: input.bootstrap.pendingStatus,
    prepareJobStore: input.prepareJobStore,
  });
}

export async function resolvePrepareTargetBootstrap(
  input: ResolvePrepareTargetBootstrapInput,
): Promise<SessionHandoffPrepareTargetBootstrapResult> {
  const persistedJob = await readPersistedPrepareJob({
    handoffId: input.request.handoffId,
    jobStore: input.prepareJobStore,
  });

  if (persistedJob?.prepareTargetResult) {
    return {
      kind: 'response',
      response: persistedJob.prepareTargetResult,
    };
  }

  if (persistedJob && isTerminalHandoffStatus(persistedJob.status)) {
    return {
      kind: 'response',
      response: {
        handoffId: input.request.handoffId,
        status: persistedJob.status,
      },
    };
  }

  if (persistedJob && !isTerminalHandoffStatus(persistedJob.status)) {
    if (input.activePrepareJobs.has(persistedJob.jobId)) {
      return {
        kind: 'response',
        response: {
          handoffId: input.request.handoffId,
          status: persistedJob.status,
        },
      };
    }
    const isAcceptedExplicitResume =
      input.acceptedResumeJobId === persistedJob.jobId
      && persistedJob.schemaVersion === 2
      && persistedJob.prepareRecovery.status === 'attempted';
    if (!isAcceptedExplicitResume && persistedJob.jobId.startsWith('prepare_')) {
      const interrupted = await input.prepareJobStore.hydrateInterrupted(
        persistedJob.jobId,
        Date.now(),
      );
      return {
        kind: 'response',
        response: {
          handoffId: input.request.handoffId,
          status: interrupted?.status ?? persistedJob.status,
        },
      };
    }
  }

  const jobId = persistedJob?.jobId ?? buildPrepareJobId(input.request.handoffId);
  const existingActiveJob = input.activePrepareJobs.get(jobId);
  // Consume ingress custody before returning. The delayed job holds only its
  // admitted placement, never a bootstrap whose ingress lifetime has ended.
  let memberImport: SessionHandoffPrepareTargetJobInput['memberImport'];
  if (!existingActiveJob && input.request.stateTransfer !== 'existing') {
    try {
      memberImport = await input.prepareMemberImport?.();
    } catch (error) {
      if (!error || typeof error !== 'object' || !('code' in error) || error.code !== 'agent_isolation_unavailable') throw error;
      return { kind: 'response', response: { ok: false, errorCode: 'agent_isolation_unavailable',
        error: 'Member execution setup is unavailable' } };
    }
    const { targetDirectory, targetPath, workspaceRootPath } = input.request;
    const memberRoot = memberImport?.workspaceRoot;
    if (memberRoot !== undefined && targetDirectory?.kind !== 'managed'
      && (!isCanonicalAbsolutePathInsideRoot(memberRoot, targetPath)
        || (workspaceRootPath !== undefined && !isCanonicalAbsolutePathInsideRoot(memberRoot, workspaceRootPath)))) {
      const refusal = privateProjectCheckoutRefusal('workspace_private_checkout_review_required');
      return { kind: 'response', response: { ok: false, errorCode: refusal.code, error: refusal.message } };
    }
  }
  let managedDirectoryPayloadPlacement: SessionHandoffPrepareTargetJobInput['managedDirectoryPayloadPlacement'];
  if (!existingActiveJob && input.request.targetDirectory?.kind === 'managed') {
    try {
      managedDirectoryPayloadPlacement = memberImport?.workspaceRoot !== undefined
        ? { root: memberImport.workspaceRoot, agentUid: memberImport.agentUid }
        : await input.prepareManagedDirectoryPlacement?.(input.request);
    } catch (error) {
      if (!error || typeof error !== 'object' || !('code' in error) || error.code !== 'agent_isolation_unavailable') throw error;
      return { kind: 'response', response: { ok: false, errorCode: 'agent_isolation_unavailable',
        error: 'Choose an accepted Workspace or path for this Session' } };
    }
  }
  const pendingUpdatedAtMs = Date.now();
  const createdAtMs = persistedJob?.createdAtMs ?? pendingUpdatedAtMs;
  const isRestartingPersistedJob = Boolean(
    persistedJob
    && !isTerminalHandoffStatus(persistedJob.status)
    && !input.activePrepareJobs.has(persistedJob.jobId),
  );
  const pendingStatus = buildPreparePendingStatus({
    handoffId: input.request.handoffId,
    jobId,
    transportStrategy: input.request.negotiatedTransportStrategy,
    recoveryActions: [],
    phaseDetail: isRestartingPersistedJob ? 'resuming_after_restart' : 'transferring_session',
    ...(input.request.handoffMetadataV2?.agentBundleTransferPublication
      ? {
        sessionTransfer: {
          currentBytes: 0,
          totalBytes: input.request.handoffMetadataV2.agentBundleTransferPublication.sizeBytes,
        },
      }
      : {}),
  });

  const started = await input.prepareJobStore.write(buildPrepareJobRecord({
    jobId,
    handoffId: input.request.handoffId,
    createdAtMs,
    updatedAtMs: pendingUpdatedAtMs,
    status: pendingStatus,
    prepareTargetRequest: persistedJob?.prepareTargetRequest ?? input.request,
    ...(input.prepareTargetAuthorization ? { prepareTargetAuthorization: input.prepareTargetAuthorization } : {}),
  }), 'prepare');
  if (started.kind === 'refused') {
    return { kind: 'response', response: { ok: false, errorCode: started.errorCode } };
  }
  if (started.kind === 'cancelled') {
    return {
      kind: 'response',
      response: { handoffId: input.request.handoffId, status: started.record.status },
    };
  }

  let runJob = existingActiveJob;
  if (!runJob) {
    runJob = runSessionHandoffPrepareTargetJob({
      activeServerDir: input.runtimeConfig.activeServerDir,
      jobId,
      handoffId: input.request.handoffId,
      createdAtMs,
      request: input.request,
      actualTransportStrategy: input.request.negotiatedTransportStrategy,
      pendingStatus,
      prepareTargetRequest: persistedJob?.prepareTargetRequest,
      prepareJobStore: input.prepareJobStore,
      sourceExportStore: input.sourceExportStore,
      prepareTargetJobLeaseOwnerId: input.prepareTargetJobLeaseOwnerId,
      acquirePayloadTransport: input.acquirePayloadTransport,
      importSessionBundle: input.importSessionBundle,
      ...(input.resolveExistingSessionState ? { resolveExistingSessionState: input.resolveExistingSessionState } : {}),
      ...(input.readImportRefusal ? { readImportRefusal: input.readImportRefusal } : {}),
      ...(managedDirectoryPayloadPlacement ? { managedDirectoryPayloadPlacement } : {}),
      ...(memberImport ? { memberImport } : {}),
    }).finally(() => {
      if (input.activePrepareJobs.get(jobId) === runJob) {
        input.activePrepareJobs.delete(jobId);
      }
    });
  }

  input.activePrepareJobs.set(jobId, runJob);

  return {
    kind: 'bootstrap',
    jobId,
    pendingStatus,
  };
}

export async function resumePersistedPrepareTarget(
  input: Omit<ResolvePrepareTargetBootstrapInput, 'request'> & Readonly<{
    record: SessionHandoffPrepareTargetJobRecordV2;
  }>,
): Promise<void> {
  const { record } = input;
  if (!record.prepareTargetRequest) {
    throw new Error('Interrupted prepare-target job has no persisted request');
  }
  if (record.prepareTargetRequest.handoffId !== record.handoffId) {
    throw new Error('Interrupted prepare-target job identity disagrees with its persisted request');
  }
  const result = await resolvePrepareTargetBootstrap({
    ...input,
    request: record.prepareTargetRequest,
    acceptedResumeJobId: record.jobId,
  }).catch((error: unknown): SessionHandoffPrepareTargetBootstrapResponse => {
    logger.warn('[session-handoff] Resumed target preparation failed before its worker started', { handoffId: record.handoffId, error });
    return { kind: 'response', response: { ok: false, errorCode: 'failed' } };
  });
  if (result.kind !== 'response' || !('ok' in result.response) || result.response.ok) return;

  const failedAtMs = Date.now();
  await input.prepareJobStore.write(buildPrepareJobRecord({
    jobId: record.jobId,
    handoffId: record.handoffId,
    createdAtMs: record.createdAtMs,
    updatedAtMs: failedAtMs,
    failedAtMs,
    status: { ...record.status, status: 'failed', recoveryActions: [] },
    lastErrorCode: result.response.errorCode,
    lastErrorMessage: result.response.error,
  }), 'prepare');
}
