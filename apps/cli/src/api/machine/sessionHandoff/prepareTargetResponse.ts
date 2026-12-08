import {
  type SessionHandoffPrepareTargetResultGetSuccessResponse,
  type SessionHandoffStatus,
} from '@happier-dev/protocol';

import {
  createSessionHandoffPrepareTargetJobStore,
  type SessionHandoffPrepareTargetJobRecord,
} from '../../../session/handoff/prepare/sessionHandoffPrepareTargetJobStore';


type SessionHandoffPrepareTargetJobStore = ReturnType<typeof createSessionHandoffPrepareTargetJobStore>;

export type SessionHandoffPrepareTargetResponse = Readonly<{
  handoffId: string;
  status: SessionHandoffStatus;
}> | SessionHandoffPrepareTargetResultGetSuccessResponse;

export type SessionHandoffPrepareTargetErrorResponse = Readonly<{
  ok: false;
  errorCode: string;
  error?: string;
}>;

function resolvePrepareTargetResponseFromJobRecord(input: Readonly<{
  handoffId: string;
  job: SessionHandoffPrepareTargetJobRecord;
}>): SessionHandoffPrepareTargetResponse {
  if (input.job.prepareTargetResult) {
    return input.job.prepareTargetResult;
  }
  return {
    handoffId: input.handoffId,
    status: input.job.status,
  };
}

export async function resolvePrepareTargetResponse(input: Readonly<{
  handoffId: string;
  jobId: string;
  pendingStatus: SessionHandoffStatus;
  prepareJobStore: SessionHandoffPrepareTargetJobStore;
}>): Promise<SessionHandoffPrepareTargetResponse> {
  const job = await input.prepareJobStore.read(input.jobId);
  if (job) {
    return resolvePrepareTargetResponseFromJobRecord({
      handoffId: input.handoffId,
      job,
    });
  }

  return {
    handoffId: input.handoffId,
    status: input.pendingStatus,
  };
}
