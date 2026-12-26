import { SessionHandoffPrepareTargetResultGetRequestSchema } from '@happier-dev/protocol/sessions/control/handoff/handoffSchemas';
import type { SessionHandoffStatus } from '@happier-dev/protocol';
import type { RpcHandlerContext } from '@/api/rpc/types';

import {
  createSessionHandoffPrepareTargetJobStore,
  type SessionHandoffPrepareTargetJobRecord,
} from '../../../session/handoff/prepare/sessionHandoffPrepareTargetJobStore';

type SessionHandoffPrepareTargetJobStore = ReturnType<typeof createSessionHandoffPrepareTargetJobStore>;

export type RegisterSessionHandoffPrepareTargetResultGetRpcHandlerInput = Readonly<{
  prepareJobStore: SessionHandoffPrepareTargetJobStore;
  readPersistedPrepareJob: (params: Readonly<{
    handoffId: string;
    jobStore: SessionHandoffPrepareTargetJobStore;
  }>) => Promise<SessionHandoffPrepareTargetJobRecord | null>;
  isTerminalHandoffStatus: (status: SessionHandoffStatus) => boolean;
  invalidRequest: () => Readonly<{
    ok: false;
    errorCode: 'invalid_request';
  }>;
}>;

export function createSessionHandoffPrepareTargetResultGetActionHandler(
  params: RegisterSessionHandoffPrepareTargetResultGetRpcHandlerInput,
): (raw: unknown, context?: Pick<RpcHandlerContext, 'signal'>) => Promise<unknown> {
  const {
    prepareJobStore,
    readPersistedPrepareJob,
    isTerminalHandoffStatus,
    invalidRequest,
  } = params;
  const canObserveChanges = (status: SessionHandoffStatus) =>
    status.status === 'awaiting_user_resume' || !isTerminalHandoffStatus(status);

  return async (raw: unknown, context) => {
    const parsed = SessionHandoffPrepareTargetResultGetRequestSchema.safeParse(raw);
    if (!parsed.success) return invalidRequest();
    const { handoffId, observe } = parsed.data;
    if (observe && (!context || (observe.after && observe.after.handoffId !== handoffId))) return invalidRequest();

    const readJob = () => readPersistedPrepareJob({ handoffId, jobStore: prepareJobStore });
    let persistedJob = await readJob();
    if (observe?.after && context && persistedJob && canObserveChanges(persistedJob.status)) {
      await prepareJobStore.waitForChange({ jobId: persistedJob.jobId, observedStatus: observe.after, signal: context.signal });
      persistedJob = await readJob();
    }
    if (persistedJob?.prepareTargetResult && (!observe || persistedJob.status.status === 'ready_for_cutover')) {
      return persistedJob.prepareTargetResult;
    }
    if (persistedJob) {
      if (observe && canObserveChanges(persistedJob.status)) return { handoffId, status: persistedJob.status };
      // Reuse the terminal projection for both standalone reads and live observation.
      if (isTerminalHandoffStatus(persistedJob.status)) {
        if (persistedJob.lastErrorCode) {
          return {
            ok: false,
            errorCode: persistedJob.lastErrorCode,
            ...(persistedJob.failureCause ? { failureCause: persistedJob.failureCause } : {}),
            ...(persistedJob.diagnostics?.length ? { details: { diagnostics: persistedJob.diagnostics } } : {}),
            error: persistedJob.lastErrorMessage ?? 'Session handoff preparation failed',
          } as const;
        }
        if (persistedJob.status.failure) {
          return {
            ok: false,
            errorCode: persistedJob.status.failure.code,
            ...(persistedJob.failureCause ? { failureCause: persistedJob.failureCause } : {}),
            ...(persistedJob.diagnostics?.length ? { details: { diagnostics: persistedJob.diagnostics } } : {}),
            error: persistedJob.lastErrorMessage ?? 'Prepare-target native import failed',
          } as const;
        }
        const statusCode = persistedJob.status.status;
        // `ready_for_cutover` should always have a result payload, but fail closed if the record is corrupt.
        if (statusCode === 'ready_for_cutover') {
          return {
            ok: false,
            errorCode: 'awaiting_recovery',
            error: persistedJob.lastErrorMessage ?? 'Prepare-target result missing for ready_for_cutover job',
          } as const;
        }
        if (statusCode === 'completed') {
          return {
            ok: false,
            errorCode: 'awaiting_recovery',
            error: persistedJob.lastErrorMessage ?? 'Prepare-target job completed without a ready_for_cutover result',
          } as const;
        }
        return {
          ok: false,
          errorCode: statusCode,
          ...(persistedJob.failureCause ? { failureCause: persistedJob.failureCause } : {}),
          error: persistedJob.lastErrorMessage ?? `Prepare-target job is ${statusCode}`,
        } as const;
      }
    }
    return { ok: false, errorCode: 'not_found' } as const;
  };
}
