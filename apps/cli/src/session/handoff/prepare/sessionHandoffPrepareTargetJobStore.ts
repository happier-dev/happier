import { readSessionHandoffImportDiagnostics } from '../agentBundle/importDiagnostics';
import { ActionFailureCauseV1Schema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { lazyDefinition, lazyZodSchema } from '@happier-dev/protocol/lazyZodSchema';
import { randomUUID } from 'node:crypto';
import { lstat, mkdir, readdir, readFile, rename } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

import { z } from 'zod/mini';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';

import { SessionHandoffPrepareTargetRequestSchema, SessionHandoffPrepareTargetResultGetSuccessResponseSchema } from '@happier-dev/protocol/sessions/control/handoff/handoffSchemas';
import { SESSION_HANDOFF_TRANSFER_STARTED_BEFORE_UPDATE_CODE, SessionHandoffStatusSchema } from '@happier-dev/protocol/sessions/control/handoff/handoffStatus';

import {
  releaseSessionHandoffPrepareTargetJobLease,
  tryAcquireSessionHandoffPrepareTargetJobLease,
} from './sessionHandoffPrepareTargetJobLease';
import { writeJsonAtomic } from '@/utils/fs/writeJsonAtomic';
import { resolvePrepareTargetJobPath, withPrepareTargetJobMutationLock } from './jobMutation';
import { logger } from '@/ui/logger';

const SESSION_HANDOFF_PREPARE_TARGET_JOB_SCHEMA_VERSION_V1 = 1 as const;
const SESSION_HANDOFF_PREPARE_TARGET_JOB_SCHEMA_VERSION_V2 = 2 as const;

const SessionHandoffPrepareTargetJobRecordV1Schema = lazyZodSchema(() => z
  .object({
    schemaVersion: z.literal(SESSION_HANDOFF_PREPARE_TARGET_JOB_SCHEMA_VERSION_V1),
    jobId: z.string().check(z.minLength(1)),
    handoffId: z.string().check(z.minLength(1)),
    createdAtMs: z.number().check(z.int(), z.minimum(0)),
    updatedAtMs: z.number().check(z.int(), z.minimum(0)),
    cancelRequestedAtMs: z.optional(z.number().check(z.int(), z.minimum(0))),
    abortedAtMs: z.optional(z.number().check(z.int(), z.minimum(0))),
    completedAtMs: z.optional(z.number().check(z.int(), z.minimum(0))),
    failedAtMs: z.optional(z.number().check(z.int(), z.minimum(0))),
    lastErrorMessage: z.optional(z.string().check(z.minLength(1))),
    lastErrorCode: z.optional(z.string().check(z.minLength(1))),
    failureCause: z.optional(ActionFailureCauseV1Schema),
    diagnostics: z.optional(z.pipe(z.unknown(), z.transform(readSessionHandoffImportDiagnostics))),
    status: SessionHandoffStatusSchema,
    // Persist the validated prepare-target request so the daemon can resume/restart the job after a restart,
    // even when callers keep polling status/result without issuing a second PREPARE_TARGET call.
    prepareTargetRequest: z.optional(SessionHandoffPrepareTargetRequestSchema),
    prepareTargetAuthorization: z.optional(ExternalActionExecutionAuthorizationV1Schema),
    prepareTargetResult: z.optional(SessionHandoffPrepareTargetResultGetSuccessResponseSchema),
  }).check(z.superRefine((record, ctx) => {
    if (record.status.handoffId !== record.handoffId) {
      ctx.addIssue({
        code: "custom",
        path: ['status', 'handoffId'],
        message: 'Prepare-target job status must use the same handoffId as the record',
      });
    }

    if (record.status.jobId && record.status.jobId !== record.jobId) {
      ctx.addIssue({
        code: "custom",
        path: ['status', 'jobId'],
        message: 'Prepare-target job status.jobId must match the record jobId',
      });
    }

    if (record.prepareTargetResult && record.prepareTargetResult.handoffId !== record.handoffId) {
      ctx.addIssue({
        code: "custom",
        path: ['prepareTargetResult', 'handoffId'],
        message: 'Prepare-target job result must use the same handoffId as the record',
      });
    }

    if (
      record.prepareTargetResult
      && record.prepareTargetResult.status.handoffId !== record.handoffId
    ) {
      ctx.addIssue({
        code: "custom",
        path: ['prepareTargetResult', 'status', 'handoffId'],
        message: 'Prepare-target job result status must use the same handoffId as the record',
      });
    }
  })));

const SessionHandoffPrepareRecoveryAttemptFenceV2Schema = lazyZodSchema(() => z.strictObject({
  attemptId: z.string().check(z.minLength(1), z.maxLength(256)),
  acceptedAtMs: z.number().check(z.int(), z.minimum(0)),
  acceptedRevision: z.number().check(z.int(), z.minimum(0)),
}));

const SessionHandoffPrepareRecoveryStateV2Schema = lazyZodSchema(() => z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('not_attempted') }),
  z.strictObject({
    status: z.literal('awaiting_user_resume'),
    // Observation after a crashed accepted attempt remains passive, but retains the original
    // fence so that the identical request can rejoin without granting a replacement implicitly.
    interruptedAttempt: z.optional(SessionHandoffPrepareRecoveryAttemptFenceV2Schema),
  }),
  z.strictObject({
    status: z.literal('attempted'),
    ...SessionHandoffPrepareRecoveryAttemptFenceV2Schema.shape,
  }),
]));

const SessionHandoffRuntimeResumeStateV2Schema = lazyZodSchema(() => z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('not_attempted') }),
  z.strictObject({ status: z.literal('preexisting_unowned') }),
  z.strictObject({
    status: z.literal('attempted'),
    attemptId: z.string().check(z.minLength(1)),
    acceptedAtMs: z.number().check(z.int(), z.minimum(0)),
  }),
  z.strictObject({
    status: z.literal('confirmed'),
    attemptId: z.string().check(z.minLength(1)),
    acceptedAtMs: z.number().check(z.int(), z.minimum(0)),
    confirmedAtMs: z.number().check(z.int(), z.minimum(0)),
  }),
]));

const SessionHandoffTerminalStateV2Schema = lazyZodSchema(() => z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('open') }),
  z.strictObject({
    status: z.literal('aborting'),
    operationId: z.string().check(z.minLength(1)),
    claimedRevision: z.number().check(z.int(), z.minimum(0)),
  }),
  z.strictObject({
    status: z.literal('aborted'),
    operationId: z.string().check(z.minLength(1)),
    completedRevision: z.number().check(z.int(), z.minimum(0)),
  }),
  z.strictObject({
    status: z.literal('completed'),
    operationId: z.string().check(z.minLength(1)),
    completedRevision: z.number().check(z.int(), z.minimum(0)),
  }),
]));

const SessionHandoffTargetCleanupV2Schema = lazyZodSchema(() => z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('legacy_cleanup_unavailable') }),
  z.strictObject({ status: z.literal('not_applicable'), reason: z.literal('source_only') }),
  z.strictObject({ status: z.literal('not_required') }),
  z.strictObject({ status: z.literal('pending') }),
  z.strictObject({
    status: z.literal('proved_absent'),
    proof: z.enum(['stopped', 'already_inactive']),
    provedAtMs: z.number().check(z.int(), z.minimum(0)),
  }),
  z.strictObject({
    status: z.literal('not_owned'),
    reason: z.enum(['resume_not_attempted', 'preexisting_or_adopted']),
  }),
  z.strictObject({
    status: z.literal('failed'),
    reason: z.enum(['failed', 'unreachable', 'ambiguous']),
    attemptedAtMs: z.number().check(z.int(), z.minimum(0)),
  }),
]));

const sessionHandoffPrepareTargetJobV2CommonShape = lazyDefinition(() => ({
  jobId: z.string().check(z.minLength(1)),
  handoffId: z.string().check(z.minLength(1)),
  createdAtMs: z.number().check(z.int(), z.minimum(0)),
  updatedAtMs: z.number().check(z.int(), z.minimum(0)),
  cancelRequestedAtMs: z.optional(z.number().check(z.int(), z.minimum(0))),
  abortedAtMs: z.optional(z.number().check(z.int(), z.minimum(0))),
  completedAtMs: z.optional(z.number().check(z.int(), z.minimum(0))),
  failedAtMs: z.optional(z.number().check(z.int(), z.minimum(0))),
  lastErrorMessage: z.optional(z.string().check(z.minLength(1))),
  lastErrorCode: z.optional(z.string().check(z.minLength(1))),
    failureCause: z.optional(ActionFailureCauseV1Schema),
    diagnostics: z.optional(z.pipe(z.unknown(), z.transform(readSessionHandoffImportDiagnostics))),
  status: SessionHandoffStatusSchema,
  prepareTargetRequest: z.optional(SessionHandoffPrepareTargetRequestSchema),
  prepareTargetAuthorization: z.optional(ExternalActionExecutionAuthorizationV1Schema),
  prepareTargetResult: z.optional(SessionHandoffPrepareTargetResultGetSuccessResponseSchema),
  transitionRevision: z.number().check(z.int(), z.minimum(0)),
  prepareRecovery: z._default(SessionHandoffPrepareRecoveryStateV2Schema, { status: 'not_attempted' }),
  terminal: SessionHandoffTerminalStateV2Schema,
} as const));

const SessionHandoffPreparedTargetJobRecordV2Schema = lazyZodSchema(() => z.object({
  schemaVersion: z.literal(SESSION_HANDOFF_PREPARE_TARGET_JOB_SCHEMA_VERSION_V2),
  recordKind: z.literal('prepared_target'),
  ...sessionHandoffPrepareTargetJobV2CommonShape,
  sessionId: z.string().check(z.minLength(1)),
  resume: SessionHandoffRuntimeResumeStateV2Schema,
  targetCleanup: SessionHandoffTargetCleanupV2Schema,
}));

const SessionHandoffLegacyTargetJobRecordV2Schema = lazyZodSchema(() => z.object({
  schemaVersion: z.literal(SESSION_HANDOFF_PREPARE_TARGET_JOB_SCHEMA_VERSION_V2),
  recordKind: z.literal('legacy_target'),
  ...sessionHandoffPrepareTargetJobV2CommonShape,
  resume: z.strictObject({ status: z.literal('legacy_unknown') }),
  targetCleanup: z.strictObject({ status: z.literal('legacy_cleanup_unavailable') }),
}));

const SessionHandoffSourceOnlyJobRecordV2Schema = lazyZodSchema(() => z.object({
  schemaVersion: z.literal(SESSION_HANDOFF_PREPARE_TARGET_JOB_SCHEMA_VERSION_V2),
  recordKind: z.literal('source_only'),
  ...sessionHandoffPrepareTargetJobV2CommonShape,
  sessionId: z.optional(z.string().check(z.minLength(1))),
  resume: z.strictObject({ status: z.literal('not_applicable') }),
  targetCleanup: z.strictObject({ status: z.literal('not_applicable'), reason: z.literal('source_only') }),
}));

const SessionHandoffPrepareTargetJobRecordV2Schema = lazyZodSchema(() => z.discriminatedUnion('recordKind', [
  SessionHandoffPreparedTargetJobRecordV2Schema,
  SessionHandoffLegacyTargetJobRecordV2Schema,
  SessionHandoffSourceOnlyJobRecordV2Schema,
]));

const SessionHandoffPrepareTargetJobRecordSchema = lazyZodSchema(() => z.union([
  SessionHandoffPrepareTargetJobRecordV1Schema,
  SessionHandoffPrepareTargetJobRecordV2Schema,
]));

export type SessionHandoffPrepareTargetJobRecord = z.output<typeof SessionHandoffPrepareTargetJobRecordSchema>;
export type SessionHandoffPrepareTargetJobRecordV2 = z.output<typeof SessionHandoffPrepareTargetJobRecordV2Schema>;

/** Terminal receipts, not elapsed time or failure, close retained transfer custody. */
function readSessionHandoffStorageState(record: SessionHandoffPrepareTargetJobRecord | null): 'closed' | 'in_use' | 'unknown' {
  if (!record) return 'unknown';
  if (record.schemaVersion === SESSION_HANDOFF_PREPARE_TARGET_JOB_SCHEMA_VERSION_V2) {
    if (record.terminal.status === 'completed' || record.terminal.status === 'aborted') return 'closed';
    if (record.terminal.status === 'aborting') return 'in_use';
  } else if (record.status.status === 'completed' || record.status.status === 'aborted') {
    return 'closed';
  }
  switch (record.status.status) {
    case 'pending':
    case 'ready_for_cutover':
    case 'in_progress':
    case 'awaiting_user_resume':
      return 'in_use';
    default:
      return 'unknown';
  }
}
export type SessionHandoffPrepareTargetJobRecordInput = Omit<
  z.output<typeof SessionHandoffPrepareTargetJobRecordV1Schema>,
  'schemaVersion'
>;
export type SessionHandoffPrepareTargetResumeAcceptance =
  | Readonly<{
      ok: true;
      disposition: 'accepted' | 'replay';
      record: SessionHandoffPrepareTargetJobRecordV2;
    }>
  | Readonly<{
      ok: false;
      errorCode:
        | 'not_found'
        | 'identity_conflict'
        | 'stale_revision'
        | 'attempt_conflict'
        | 'invalid_state'
        | 'reconciliation_required';
    }>;

export type SessionHandoffPrepareTargetJobStore = Readonly<{
  write: (
    record: SessionHandoffPrepareTargetJobRecordInput,
    operation?: 'prepare',
  ) => Promise<
    | Readonly<{ kind: 'written' | 'cancelled'; record: SessionHandoffPrepareTargetJobRecord }>
    | Readonly<{ kind: 'refused'; errorCode: 'not_ready' }>
  >;
  read: (jobId: string) => Promise<SessionHandoffPrepareTargetJobRecord | null>;
  waitForChange: (input: Readonly<{
    jobId: string;
    observedStatus: SessionHandoffPrepareTargetJobRecord['status'];
    signal: AbortSignal;
  }>) => Promise<void>;
  waitForCancellation: (input: Readonly<{ jobId: string; signal: AbortSignal }>) => Promise<void>;
  findByHandoffId: (handoffId: string) => Promise<SessionHandoffPrepareTargetJobRecord | null>;
  list: (input?: Readonly<{ handoffId?: string }>) => Promise<readonly SessionHandoffPrepareTargetJobRecord[]>;
  update: (
    jobId: string,
    updater: (
      current: SessionHandoffPrepareTargetJobRecord,
    ) => Omit<SessionHandoffPrepareTargetJobRecord, 'schemaVersion'>,
  ) => Promise<SessionHandoffPrepareTargetJobRecord | null>;
  upgradeReadyV1ToPreparedV2: (input: Readonly<{
    jobId: string;
    sessionId: string;
  }>) => Promise<SessionHandoffPrepareTargetJobRecordV2>;
  transitionPredecessorV2: (
    jobId: string,
    updater: (
      current: SessionHandoffPrepareTargetJobRecordV2,
    ) => Omit<SessionHandoffPrepareTargetJobRecordV2, 'schemaVersion'> | null,
  ) => Promise<SessionHandoffPrepareTargetJobRecordV2 | null>;
  hydrateInterrupted: (jobId: string, nowMs: number) => Promise<SessionHandoffPrepareTargetJobRecord | null>;
  acceptPrepareTargetResume: (input: Readonly<{
    jobId: string;
    handoffId: string;
    expectedRevision: number;
    attemptId: string;
    nowMs: number;
  }>) => Promise<SessionHandoffPrepareTargetResumeAcceptance>;
}>;

function assertV1Identity(
  current: z.output<typeof SessionHandoffPrepareTargetJobRecordV1Schema>,
  next: Readonly<{ jobId: string; handoffId: string; createdAtMs: number }>,
): void {
  if (
    next.jobId !== current.jobId
    || next.handoffId !== current.handoffId
    || next.createdAtMs !== current.createdAtMs
  ) {
    throw new Error('Session handoff legacy v1 job identity is immutable');
  }
}

function assertV2Identity(
  current: SessionHandoffPrepareTargetJobRecordV2,
  next: SessionHandoffPrepareTargetJobRecordV2,
): void {
  const currentSessionId = 'sessionId' in current ? current.sessionId : undefined;
  const nextSessionId = 'sessionId' in next ? next.sessionId : undefined;
  if (
    next.jobId !== current.jobId
    || next.handoffId !== current.handoffId
    || next.recordKind !== current.recordKind
    || next.createdAtMs !== current.createdAtMs
    || nextSessionId !== currentSessionId
  ) {
    throw new Error('Session handoff v2 job identity is immutable');
  }
  if (!isDeepStrictEqual(next.prepareTargetRequest, current.prepareTargetRequest)) {
    throw new Error('Session handoff prepare-target semantic request is immutable');
  }
  if (!isDeepStrictEqual(next.prepareTargetAuthorization, current.prepareTargetAuthorization)) {
    throw new Error('Session handoff prepare-target authority is immutable');
  }
  if (next.transitionRevision !== current.transitionRevision + 1) {
    throw new Error('Session handoff v2 transition revision must advance exactly once');
  }
  if (next.updatedAtMs < current.updatedAtMs) {
    throw new Error('Session handoff v2 updatedAtMs cannot move backward');
  }
  if (current.prepareRecovery.status === 'attempted') {
    const nextAttempt =
      next.prepareRecovery.status === 'attempted'
        ? next.prepareRecovery
        : next.prepareRecovery.status === 'awaiting_user_resume'
          ? next.prepareRecovery.interruptedAttempt
          : undefined;
    if (!isSamePrepareRecoveryAttempt(nextAttempt, current.prepareRecovery)) {
      throw new Error('Session handoff prepare recovery attempt identity is immutable');
    }
  }
  if (current.prepareRecovery.status === 'awaiting_user_resume') {
    if (next.prepareRecovery.status === 'not_attempted') {
      throw new Error('Session handoff prepare recovery state cannot move backward');
    }
    const interruptedAttempt = current.prepareRecovery.interruptedAttempt;
    if (interruptedAttempt && next.prepareRecovery.status === 'awaiting_user_resume') {
      if (!isSamePrepareRecoveryAttempt(next.prepareRecovery.interruptedAttempt, interruptedAttempt)) {
        throw new Error('Session handoff interrupted prepare recovery attempt identity is immutable');
      }
    }
    if (next.prepareRecovery.status === 'attempted') {
      const rejoinsInterruptedAttempt = interruptedAttempt
        ? isSamePrepareRecoveryAttempt(next.prepareRecovery, interruptedAttempt)
        : false;
      const acceptsCurrentRevisionAttempt =
        next.prepareRecovery.acceptedRevision === current.transitionRevision;
      if (!rejoinsInterruptedAttempt && !acceptsCurrentRevisionAttempt) {
        throw new Error('Session handoff prepare recovery attempt must rejoin its fence or accept the current revision');
      }
    }
  }
}

function assertPredecessorV2Transition(
  current: SessionHandoffPrepareTargetJobRecordV2,
  next: SessionHandoffPrepareTargetJobRecordV2,
): void {
  assertV2Identity(current, next);
  if (current.recordKind === 'prepared_target' && next.recordKind === 'prepared_target') {
    if (current.resume.status === 'not_attempted') {
      if (
        next.resume.status !== 'not_attempted'
        && next.resume.status !== 'preexisting_unowned'
        && next.resume.status !== 'attempted'
      ) {
        throw new Error('Session handoff predecessor resume cannot skip directly to confirmed');
      }
    } else if (current.resume.status === 'preexisting_unowned') {
      if (next.resume.status !== 'preexisting_unowned') {
        throw new Error('Session handoff predecessor unowned resume classification is immutable');
      }
    } else if (current.resume.status === 'attempted') {
      if (
        (next.resume.status !== 'attempted' && next.resume.status !== 'confirmed')
        || next.resume.attemptId !== current.resume.attemptId
        || next.resume.acceptedAtMs !== current.resume.acceptedAtMs
      ) {
        throw new Error('Session handoff predecessor resume attempt identity is immutable');
      }
    } else if (
      next.resume.status !== 'confirmed'
      || next.resume.attemptId !== current.resume.attemptId
      || next.resume.acceptedAtMs !== current.resume.acceptedAtMs
      || next.resume.confirmedAtMs !== current.resume.confirmedAtMs
    ) {
      throw new Error('Session handoff predecessor confirmed resume is immutable');
    }
  }
  if (current.terminal.status === 'completed' || current.terminal.status === 'aborted') {
    throw new Error('Session handoff predecessor terminal state is immutable');
  }
  if (
    current.terminal.status === 'aborting'
    && (
      (next.terminal.status !== 'aborting' && next.terminal.status !== 'aborted')
      || next.terminal.operationId !== current.terminal.operationId
    )
  ) {
    throw new Error('Session handoff predecessor abort operation identity is immutable');
  }
  const terminalRevision =
    next.terminal.status === 'aborting'
      ? next.terminal.claimedRevision
      : next.terminal.status === 'completed' || next.terminal.status === 'aborted'
        ? next.terminal.completedRevision
        : null;
  if (terminalRevision !== null && terminalRevision !== next.transitionRevision) {
    throw new Error('Session handoff predecessor terminal revision must match the transition');
  }
}

function isSamePrepareRecoveryAttempt(
  left: Readonly<{
    attemptId: string;
    acceptedAtMs: number;
    acceptedRevision: number;
  }> | undefined,
  right: Readonly<{
    attemptId: string;
    acceptedAtMs: number;
    acceptedRevision: number;
  }>,
): boolean {
  return left?.attemptId === right.attemptId
    && left.acceptedAtMs === right.acceptedAtMs
    && left.acceptedRevision === right.acceptedRevision;
}

function buildInterruptedProgress(
  progress: z.output<typeof SessionHandoffStatusSchema>['progress'],
  nowMs: number,
  phaseDetail: 'daemon_restart_awaiting_user_resume' | 'daemon_restart_reconciliation_required',
) {
  return {
    ...(progress ?? {
      updatedAtMs: nowMs,
      checkpoint: 'stage_target' as const,
      planned: {},
      transferred: {},
    }),
    updatedAtMs: Math.max(progress?.updatedAtMs ?? 0, nowMs),
    current: {
      ...(progress?.current ?? {}),
      phaseDetail,
    },
    resumable: true,
  };
}

function toInterruptedLegacyTargetV2(
  current: z.output<typeof SessionHandoffPrepareTargetJobRecordV1Schema>,
  nowMs: number,
): SessionHandoffPrepareTargetJobRecordV2 {
  const progress = current.status.progress;
  const canResume = current.prepareTargetRequest !== undefined;
  return SessionHandoffLegacyTargetJobRecordV2Schema.parse({
    ...current,
    schemaVersion: SESSION_HANDOFF_PREPARE_TARGET_JOB_SCHEMA_VERSION_V2,
    recordKind: 'legacy_target',
    updatedAtMs: Math.max(current.updatedAtMs, nowMs),
    transitionRevision: 0,
    prepareRecovery: canResume ? { status: 'awaiting_user_resume' } : { status: 'not_attempted' },
    resume: { status: 'legacy_unknown' },
    terminal: { status: 'open' },
    targetCleanup: { status: 'legacy_cleanup_unavailable' },
    status: {
      ...current.status,
      status: canResume ? 'awaiting_user_resume' : 'reconciliation_required',
      progress: buildInterruptedProgress(
        progress,
        nowMs,
        canResume
          ? 'daemon_restart_awaiting_user_resume'
          : 'daemon_restart_reconciliation_required',
      ),
    },
  });
}

function isTerminalPrepareTargetStatusCode(status: SessionHandoffPrepareTargetJobRecord['status']['status']): boolean {
  return status === 'ready_for_cutover'
    || status === 'completed'
    || status === 'aborted'
    || status === 'failed'
    || status === 'awaiting_recovery'
    || status === 'awaiting_user_resume'
    || status === 'reconciliation_required';
}

export async function recoverSessionHandoffPrepareTargetJobsAfterRestart(input: Readonly<{
  activeServerDir: string;
  nowMs: number;
}>): Promise<Readonly<{ deferredByLiveRunnerLease: boolean }>> {
  const store = createSessionHandoffPrepareTargetJobStore({ activeServerDir: input.activeServerDir });
  const jobs = await store.list();
  const deferredByLiveRunnerLease = await Promise.all(jobs.map(async (job) => {
    if (isTerminalPrepareTargetStatusCode(job.status.status)) {
      return false;
    }

    // Fail closed: if another daemon instance still owns a live durable lease, do not reconstruct
    // an explicit recovery state, since doing so would clobber a legitimately advancing job.
    const probeOwnerId = `cli-daemon:${process.pid}:prepare-target-recovery:${randomUUID()}`;
    const leaseAttempt = await tryAcquireSessionHandoffPrepareTargetJobLease({
      activeServerDir: input.activeServerDir,
      jobId: job.jobId,
      ownerId: probeOwnerId,
      nowMs: input.nowMs,
    });
    if (!leaseAttempt.acquired) {
      return true;
    }
    try {
      if (!job.cancelRequestedAtMs) {
        await store.hydrateInterrupted(job.jobId, input.nowMs);
        return false;
      }

      await store.update(job.jobId, (current) => {
        const { schemaVersion: _schemaVersion, ...rest } = current;
        const previousProgress = rest.status.progress;
        const nextProgress = previousProgress
          ? {
            ...previousProgress,
            updatedAtMs: input.nowMs,
            current: {
              ...(previousProgress.current ?? {}),
              phaseDetail: 'daemon_restart_missing_runner',
            },
          }
          : previousProgress;

        const recoveryMessage = 'Daemon restarted while the handoff prepare-target job was in progress';

        if (rest.cancelRequestedAtMs) {
          return {
            ...rest,
            updatedAtMs: input.nowMs,
            abortedAtMs: rest.abortedAtMs ?? input.nowMs,
            status: {
              ...rest.status,
              status: 'aborted',
              ...(nextProgress ? { progress: nextProgress } : {}),
            },
            lastErrorMessage: rest.lastErrorMessage ?? recoveryMessage,
          };
        }

        return {
          ...rest,
          updatedAtMs: input.nowMs,
          status: {
            ...rest.status,
            status: 'awaiting_recovery',
            ...(nextProgress ? { progress: nextProgress } : {}),
          },
          lastErrorMessage: rest.lastErrorMessage ?? recoveryMessage,
        };
      });
      return false;
    } finally {
      await releaseSessionHandoffPrepareTargetJobLease({ activeServerDir: input.activeServerDir,
        jobId: job.jobId, ownerId: probeOwnerId, leaseId: leaseAttempt.lease.leaseId });
    }
  }));
  return {
    deferredByLiveRunnerLease: deferredByLiveRunnerLease.some(Boolean),
  };
}

async function quarantineInvalidPrepareTargetJobFile(filePath: string): Promise<void> {
  const quarantinePath = `${filePath}.invalid-${Date.now()}-${randomUUID()}`;
  try {
    await rename(filePath, quarantinePath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException | null)?.code === 'ENOENT') return;
    throw error;
  }
  logger.debug(
    `[SESSION HANDOFF] Quarantined invalid prepare-target job '${filePath}' as '${quarantinePath}'`,
  );
}

/**
 * Reads while the job mutation lock is held. Invalid retained bytes are moved
 * aside once so one torn job cannot block recovery of every valid job after
 * each daemon restart. The exact bytes remain available for diagnosis.
 */
async function readPrepareTargetJobFileUnlocked(filePath: string, quarantineInvalid = true): Promise<SessionHandoffPrepareTargetJobRecord | null> {
  try {
    const raw = await readFile(filePath, 'utf8');
    let decoded: unknown;
    try {
      decoded = JSON.parse(raw) as unknown;
    } catch {
      if (quarantineInvalid) await quarantineInvalidPrepareTargetJobFile(filePath);
      return null;
    }
    return parseStoredPrepareTargetJob(decoded);
  } catch (error) {
    const nodeError = error as NodeJS.ErrnoException;
    if (nodeError?.code === 'ENOENT') {
      return null;
    }
    throw error;
  }
}

export function buildPrepareJobId(handoffId: string): string {
  return `prepare_${handoffId}`;
}

export function buildSourceExportOnlyPrepareJobId(handoffId: string): string {
  return `source_${handoffId}`;
}

function selectHandoffJob(records: readonly SessionHandoffPrepareTargetJobRecord[], handoffId: string): SessionHandoffPrepareTargetJobRecord | null {
  let latestPrepare: SessionHandoffPrepareTargetJobRecord | null = null;
  let latestSource: SessionHandoffPrepareTargetJobRecord | null = null;
  let latestFallback: SessionHandoffPrepareTargetJobRecord | null = null;
  for (const record of records) {
    if (record.handoffId !== handoffId) continue;
    if (record.jobId.startsWith('prepare_')) {
      if (!latestPrepare || record.updatedAtMs > latestPrepare.updatedAtMs) latestPrepare = record;
    } else if (record.jobId.startsWith('source_')) {
      if (!latestSource || record.updatedAtMs > latestSource.updatedAtMs) latestSource = record;
    } else if (!latestFallback || record.updatedAtMs > latestFallback.updatedAtMs) {
      latestFallback = record;
    }
  }
  return latestPrepare ?? latestSource ?? latestFallback;
}

/** Observational read: do not acquire mutation locks, create directories or quarantine bytes. */
export async function readSessionHandoffStorageStates(input: Readonly<{ activeServerDir: string }>): Promise<ReadonlyMap<string, 'closed' | 'in_use' | 'unknown'>> {
  const directory = join(input.activeServerDir, 'session-handoff', 'prepare-target-jobs');
  const directoryStat = await lstat(directory).catch(() => null);
  if (!directoryStat?.isDirectory() || directoryStat.isSymbolicLink()) return new Map();
  const entries = (await readdir(directory, { withFileTypes: true }))
    .filter(entry => entry.isFile() && !entry.isSymbolicLink() && entry.name.endsWith('.json'));
  const records = (await Promise.all(entries.map(async (entry) => {
    const record = await readPrepareTargetJobFileUnlocked(join(directory, entry.name), false);
    return record && entry.name === `${record.jobId}.json` ? record : null;
  }))).filter((record): record is SessionHandoffPrepareTargetJobRecord => record !== null);
  return new Map([...new Set(records.map(record => record.handoffId))].map(handoffId => [
    handoffId, readSessionHandoffStorageState(selectHandoffJob(records, handoffId)),
  ]));
}

/**
 * Reads an atomically written job file without acquiring a mutation lock on the
 * common valid path. Only a corrupt/torn JSON file acquires the mutation lock
 * to serialize quarantine.
 */
async function readPrepareTargetJobFile(filePath: string): Promise<SessionHandoffPrepareTargetJobRecord | null> {
  try {
    const raw = await readFile(filePath, 'utf8');
    let decoded: unknown;
    try {
      decoded = JSON.parse(raw) as unknown;
    } catch {
      return await withPrepareTargetJobMutationLock(
        filePath,
        async () => await readPrepareTargetJobFileUnlocked(filePath),
      );
    }
    return parseStoredPrepareTargetJob(decoded);
  } catch (error) {
    const nodeError = error as NodeJS.ErrnoException;
    if (nodeError?.code === 'ENOENT') {
      return null;
    }
    throw error;
  }
}

function parseStoredPrepareTargetJob(value: unknown): SessionHandoffPrepareTargetJobRecord | null {
  const parsed = createStoredReadSchema(SessionHandoffPrepareTargetJobRecordSchema)
    .safeParse(normalizePredecessorV2RecoveryActions(value));
  if (!parsed.success) return null;
  const job = parsed.data;
  if (job.schemaVersion !== SESSION_HANDOFF_PREPARE_TARGET_JOB_SCHEMA_VERSION_V1
    || !job.jobId.startsWith('prepare_') || job.prepareTargetResult || job.cancelRequestedAtMs !== undefined
    || (job.status.status !== 'pending' && job.status.status !== 'in_progress'
      && job.status.status !== 'awaiting_user_resume' && job.status.status !== 'awaiting_recovery')) {
    return job;
  }

  // The admitted request already validated the publication and normalized its spelling.
  // Only the stored predecessor field can identify a transfer created by the old writer.
  const stored = value as { prepareTargetRequest?: { handoffMetadataV2?: Record<string, unknown> } };
  const publications = stored.prepareTargetRequest?.handoffMetadataV2;
  if (!publications?.providerBundleTransferPublication || publications.agentBundleTransferPublication) return job;

  const code = SESSION_HANDOFF_TRANSFER_STARTED_BEFORE_UPDATE_CODE;
  const message = 'This transfer was started before the update. Start it again from the original Session.';
  return {
    ...job,
    lastErrorCode: code,
    lastErrorMessage: message,
    status: {
      ...job.status,
      status: 'failed',
      recoveryActions: [],
      failure: { code, message },
      ...(job.status.progress ? { progress: { ...job.status.progress, resumable: false } } : {}),
    },
  };
}

/**
 * The exact remote-dev 1b32cdc6 V2 record can persist retry_target_cleanup, which the current
 * recovery owner intentionally replaced with retrying the idempotent abort RPC while keeping the
 * source stopped. Normalize only this persisted predecessor seam; do not loosen the protocol-wide
 * recovery-action union. Remove with the V2 predecessor adapter once those records are unreachable.
 */
function normalizePredecessorV2RecoveryActions(value: unknown): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  const record = value as Record<string, unknown>;
  if (record.schemaVersion !== SESSION_HANDOFF_PREPARE_TARGET_JOB_SCHEMA_VERSION_V2) return value;
  const normalizeStatus = (candidate: unknown): unknown => {
    if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) return candidate;
    const status = candidate as Record<string, unknown>;
    if (!Array.isArray(status.recoveryActions) || !status.recoveryActions.includes('retry_target_cleanup')) {
      return candidate;
    }
    return {
      ...status,
      recoveryActions: status.recoveryActions.filter(
        (action) => action !== 'retry_target_cleanup',
      ),
    };
  };
  const prepareTargetResult =
    record.prepareTargetResult
    && typeof record.prepareTargetResult === 'object'
    && !Array.isArray(record.prepareTargetResult)
      ? record.prepareTargetResult as Record<string, unknown>
      : null;
  return {
    ...record,
    status: normalizeStatus(record.status),
    ...(prepareTargetResult
      ? {
          prepareTargetResult: {
            ...prepareTargetResult,
            status: normalizeStatus(prepareTargetResult.status),
          },
        }
      : {}),
  };
}
const waitingForWrites = new Map<string, Set<(record: SessionHandoffPrepareTargetJobRecord) => void>>();

export function createSessionHandoffPrepareTargetJobStore(input: Readonly<{
  activeServerDir: string;
}>): SessionHandoffPrepareTargetJobStore {
  const jobsDirectory = join(input.activeServerDir, 'session-handoff', 'prepare-target-jobs');

  const publishRecord = async (jobPath: string, record: SessionHandoffPrepareTargetJobRecord): Promise<void> => {
    await writeJsonAtomic(jobPath, record);
    for (const notify of waitingForWrites.get(jobPath) ?? []) notify(record);
  };

  function resolveJobPath(jobId: string): string {
    return resolve(resolvePrepareTargetJobPath(input.activeServerDir, jobId));
  }

  async function waitForRecord(
    jobId: string,
    signal: AbortSignal,
    matches: (record: SessionHandoffPrepareTargetJobRecord) => boolean,
  ): Promise<void> {
    signal.throwIfAborted();
    const jobPath = resolveJobPath(jobId);
    return await new Promise<void>((resolve, reject) => {
      const waiters = waitingForWrites.get(jobPath) ?? new Set<(record: SessionHandoffPrepareTargetJobRecord) => void>();
      let settled = false;
      const finish = (error?: unknown) => {
        if (settled) return;
        settled = true;
        waiters.delete(onWrite);
        if (waiters.size === 0) waitingForWrites.delete(jobPath);
        signal.removeEventListener('abort', onAbort);
        if (error === undefined) resolve();
        else reject(error);
      };
      const onWrite = (record: SessionHandoffPrepareTargetJobRecord) => {
        if (matches(record)) finish();
      };
      const onAbort = () => finish(signal.reason);
      waiters.add(onWrite);
      waitingForWrites.set(jobPath, waiters);
      signal.addEventListener('abort', onAbort, { once: true });
      // Subscribe before this observational read: an atomic write between the
      // caller's snapshot and subscription must settle the same wait.
      void readPrepareTargetJobFileUnlocked(jobPath, false).then(record => {
        if (record) onWrite(record);
        else finish();
      }, finish);
    });
  }

  return {
    waitForChange({ jobId, observedStatus, signal }) {
      return waitForRecord(jobId, signal, record => !isDeepStrictEqual(record.status, observedStatus));
    },
    waitForCancellation({ jobId, signal }) {
      return waitForRecord(jobId, signal, record => record.cancelRequestedAtMs !== undefined);
    },
    async write(record, operation) {
      const jobPath = resolveJobPath(record.jobId);
      return await withPrepareTargetJobMutationLock(jobPath, async () => {
        const current = await readPrepareTargetJobFileUnlocked(jobPath);
        const cancelled = operation === 'prepare' && current?.cancelRequestedAtMs !== undefined;
        if (cancelled) {
          if (current.status.status === 'aborted') {
            return { kind: 'cancelled', record: current };
          }
          if (current.schemaVersion === SESSION_HANDOFF_PREPARE_TARGET_JOB_SCHEMA_VERSION_V2
            && current.terminal.status === 'aborting') {
            return { kind: 'refused', errorCode: 'not_ready' };
          }
          // A retained cancellation marker can predate the aborted status. Settle
          // it here without publishing the worker's late progress or result.
          const updatedAtMs = Math.max(current.updatedAtMs, record.updatedAtMs);
          record = {
            ...current,
            updatedAtMs,
            abortedAtMs: current.abortedAtMs ?? updatedAtMs,
            status: { ...current.status, status: 'aborted' },
            prepareTargetRequest: current.prepareTargetRequest ?? record.prepareTargetRequest,
            prepareTargetResult: undefined,
          };
        }
        await mkdir(jobsDirectory, { recursive: true });
        if (current?.schemaVersion === SESSION_HANDOFF_PREPARE_TARGET_JOB_SCHEMA_VERSION_V2) {
          const next = SessionHandoffPrepareTargetJobRecordV2Schema.parse({
            ...current,
            ...record,
            schemaVersion: SESSION_HANDOFF_PREPARE_TARGET_JOB_SCHEMA_VERSION_V2,
            transitionRevision: current.transitionRevision + 1,
            prepareRecovery: current.prepareRecovery,
            updatedAtMs: Math.max(current.updatedAtMs, record.updatedAtMs),
          });
          assertV2Identity(current, next);
          await publishRecord(jobPath, next);
          return { kind: cancelled ? 'cancelled' : 'written', record: next };
        }
        const parsed = SessionHandoffPrepareTargetJobRecordV1Schema.parse({
          ...(current?.prepareTargetAuthorization ? { prepareTargetAuthorization: current.prepareTargetAuthorization } : {}),
          ...record,
          schemaVersion: SESSION_HANDOFF_PREPARE_TARGET_JOB_SCHEMA_VERSION_V1,
        });
        if (current) assertV1Identity(current, parsed);
        await publishRecord(jobPath, parsed);
        return { kind: cancelled ? 'cancelled' : 'written', record: parsed };
      });
    },
    async read(jobId) {
      return await readPrepareTargetJobFile(resolveJobPath(jobId));
    },
    async findByHandoffId(handoffId) {
      await mkdir(jobsDirectory, { recursive: true });
      const entries = (await readdir(jobsDirectory)).filter(entry => entry.endsWith('.json'));
      for (const jobId of [buildPrepareJobId(handoffId), buildSourceExportOnlyPrepareJobId(handoffId)]) {
        const fileName = `${jobId}.json`;
        if (!entries.includes(fileName)) continue;
        const record = await readPrepareTargetJobFile(join(jobsDirectory, fileName));
        if (record?.handoffId === handoffId && record.jobId === jobId) return record;
      }
      const records = (await Promise.all(entries.map(entry => readPrepareTargetJobFile(join(jobsDirectory, entry)))))
        .filter((record): record is SessionHandoffPrepareTargetJobRecord => record !== null);
      return selectHandoffJob(records, handoffId);
    },
    async list(input) {
      await mkdir(jobsDirectory, { recursive: true });
      const entries = (await readdir(jobsDirectory)).filter(entry => entry.endsWith('.json'));
      const records = (await Promise.all(entries.map(entry => readPrepareTargetJobFile(join(jobsDirectory, entry)))))
        .filter((record): record is SessionHandoffPrepareTargetJobRecord =>
          record !== null && (!input?.handoffId || record.handoffId === input.handoffId));
      records.sort((left, right) => right.updatedAtMs - left.updatedAtMs);
      return records;
    },
    async update(jobId, updater) {
      const jobPath = resolveJobPath(jobId);
      return await withPrepareTargetJobMutationLock(jobPath, async () => {
        const current = await readPrepareTargetJobFileUnlocked(jobPath);
        if (!current) return null;
        const nextInput = updater(structuredClone(current));
        if (current.schemaVersion === SESSION_HANDOFF_PREPARE_TARGET_JOB_SCHEMA_VERSION_V2) {
          const next = SessionHandoffPrepareTargetJobRecordV2Schema.parse({
            ...nextInput,
            schemaVersion: SESSION_HANDOFF_PREPARE_TARGET_JOB_SCHEMA_VERSION_V2,
            transitionRevision: current.transitionRevision + 1,
            prepareRecovery: current.prepareRecovery,
            updatedAtMs: Math.max(current.updatedAtMs, nextInput.updatedAtMs),
          });
          assertV2Identity(current, next);
          await publishRecord(jobPath, next);
          return next;
        }
        const next = SessionHandoffPrepareTargetJobRecordV1Schema.parse({
          ...nextInput,
          schemaVersion: SESSION_HANDOFF_PREPARE_TARGET_JOB_SCHEMA_VERSION_V1,
        });
        assertV1Identity(current, next);
        await publishRecord(jobPath, next);
        return next;
      });
    },
    async upgradeReadyV1ToPreparedV2(upgradeInput) {
      const jobPath = resolveJobPath(upgradeInput.jobId);
      return await withPrepareTargetJobMutationLock(jobPath, async () => {
        const current = await readPrepareTargetJobFileUnlocked(jobPath);
        if (!current) {
          throw new Error(`Session handoff prepare-target job not found: ${upgradeInput.jobId}`);
        }
        if (current.schemaVersion === SESSION_HANDOFF_PREPARE_TARGET_JOB_SCHEMA_VERSION_V2) {
          if (
            current.recordKind !== 'prepared_target'
            || current.sessionId !== upgradeInput.sessionId
          ) {
            throw new Error('Existing v2 handoff job does not match the exact target session');
          }
          return current;
        }
        if (current.status.status !== 'ready_for_cutover' || !current.prepareTargetResult) {
          throw new Error('Only a ready v1 target job can be promoted for predecessor V2 resume');
        }
        const promoted = SessionHandoffPreparedTargetJobRecordV2Schema.parse({
          ...current,
          schemaVersion: SESSION_HANDOFF_PREPARE_TARGET_JOB_SCHEMA_VERSION_V2,
          recordKind: 'prepared_target',
          sessionId: upgradeInput.sessionId,
          transitionRevision: 0,
          prepareRecovery: { status: 'not_attempted' },
          resume: { status: 'not_attempted' },
          terminal: { status: 'open' },
          targetCleanup: { status: 'not_required' },
        });
        await publishRecord(jobPath, promoted);
        return promoted;
      });
    },
    async transitionPredecessorV2(jobId, updater) {
      const jobPath = resolveJobPath(jobId);
      return await withPrepareTargetJobMutationLock(jobPath, async () => {
        const current = await readPrepareTargetJobFileUnlocked(jobPath);
        if (!current) return null;
        if (current.schemaVersion !== SESSION_HANDOFF_PREPARE_TARGET_JOB_SCHEMA_VERSION_V2) {
          throw new Error('Predecessor V2 transition cannot mutate a v1 handoff job');
        }
        const baseline = structuredClone(current);
        const nextInput = updater(structuredClone(baseline));
        if (nextInput === null) return baseline;
        const next = SessionHandoffPrepareTargetJobRecordV2Schema.parse({
          ...nextInput,
          schemaVersion: SESSION_HANDOFF_PREPARE_TARGET_JOB_SCHEMA_VERSION_V2,
        });
        assertPredecessorV2Transition(baseline, next);
        await publishRecord(jobPath, next);
        return next;
      });
    },
    async hydrateInterrupted(jobId, nowMs) {
      const jobPath = resolveJobPath(jobId);
      return await withPrepareTargetJobMutationLock(jobPath, async () => {
        const current = await readPrepareTargetJobFileUnlocked(jobPath);
        if (!current || isTerminalPrepareTargetStatusCode(current.status.status)) {
          return current;
        }
        if (current.schemaVersion === SESSION_HANDOFF_PREPARE_TARGET_JOB_SCHEMA_VERSION_V1) {
          const converted = toInterruptedLegacyTargetV2(current, nowMs);
          await publishRecord(jobPath, converted);
          return converted;
        }
        if (current.prepareRecovery.status === 'awaiting_user_resume') {
          return current;
        }
        const progress = current.status.progress;
        const canResume = current.prepareTargetRequest !== undefined;
        const interruptedAttempt =
          current.prepareRecovery.status === 'attempted'
            ? {
                attemptId: current.prepareRecovery.attemptId,
                acceptedAtMs: current.prepareRecovery.acceptedAtMs,
                acceptedRevision: current.prepareRecovery.acceptedRevision,
              }
            : undefined;
        const next = SessionHandoffPrepareTargetJobRecordV2Schema.parse({
          ...current,
          transitionRevision: current.transitionRevision + 1,
          updatedAtMs: Math.max(current.updatedAtMs, nowMs),
          prepareRecovery:
            canResume || interruptedAttempt
              ? {
                  status: 'awaiting_user_resume',
                  ...(interruptedAttempt ? { interruptedAttempt } : {}),
                }
              : { status: 'not_attempted' },
          status: {
            ...current.status,
            status: canResume ? 'awaiting_user_resume' : 'reconciliation_required',
            progress: buildInterruptedProgress(
              progress,
              nowMs,
              canResume
                ? 'daemon_restart_awaiting_user_resume'
                : 'daemon_restart_reconciliation_required',
            ),
          },
        });
        assertV2Identity(current, next);
        await publishRecord(jobPath, next);
        return next;
      });
    },
    async acceptPrepareTargetResume(resumeInput) {
      const jobPath = resolveJobPath(resumeInput.jobId);
      return await withPrepareTargetJobMutationLock(jobPath, async () => {
        const current = await readPrepareTargetJobFileUnlocked(jobPath);
        if (!current) return { ok: false, errorCode: 'not_found' } as const;
        if (
          current.jobId !== resumeInput.jobId
          || current.handoffId !== resumeInput.handoffId
        ) {
          return { ok: false, errorCode: 'identity_conflict' } as const;
        }
        if (current.schemaVersion !== SESSION_HANDOFF_PREPARE_TARGET_JOB_SCHEMA_VERSION_V2) {
          return { ok: false, errorCode: 'invalid_state' } as const;
        }
        if (current.prepareRecovery.status === 'attempted') {
          if (current.prepareRecovery.attemptId !== resumeInput.attemptId) {
            return { ok: false, errorCode: 'attempt_conflict' } as const;
          }
          if (resumeInput.expectedRevision !== current.prepareRecovery.acceptedRevision) {
            return { ok: false, errorCode: 'stale_revision' } as const;
          }
          return { ok: true, disposition: 'replay', record: current } as const;
        }
        const interruptedAttempt =
          current.prepareRecovery.status === 'awaiting_user_resume'
            ? current.prepareRecovery.interruptedAttempt
            : undefined;
        const rejoinsInterruptedAttempt =
          interruptedAttempt?.attemptId === resumeInput.attemptId;
        if (
          rejoinsInterruptedAttempt
            ? resumeInput.expectedRevision !== interruptedAttempt.acceptedRevision
            : current.transitionRevision !== resumeInput.expectedRevision
        ) {
          return { ok: false, errorCode: 'stale_revision' } as const;
        }
        if (current.prepareRecovery.status !== 'awaiting_user_resume') {
          return { ok: false, errorCode: 'invalid_state' } as const;
        }
        if (!current.prepareTargetRequest) {
          return { ok: false, errorCode: 'reconciliation_required' } as const;
        }
        const progress = current.status.progress;
        const next = SessionHandoffPrepareTargetJobRecordV2Schema.parse({
          ...current,
          transitionRevision: current.transitionRevision + 1,
          updatedAtMs: Math.max(current.updatedAtMs, resumeInput.nowMs),
          prepareRecovery: {
            status: 'attempted',
            attemptId: resumeInput.attemptId,
            acceptedAtMs: rejoinsInterruptedAttempt
              ? interruptedAttempt.acceptedAtMs
              : resumeInput.nowMs,
            acceptedRevision: rejoinsInterruptedAttempt
              ? interruptedAttempt.acceptedRevision
              : current.transitionRevision,
          },
          status: {
            ...current.status,
            status: 'pending',
            ...(progress
              ? {
                  progress: {
                    ...progress,
                    updatedAtMs: Math.max(progress.updatedAtMs, resumeInput.nowMs),
                    current: {
                      ...(progress.current ?? {}),
                      phaseDetail: 'resuming_after_explicit_request',
                    },
                    resumable: false,
                  },
                }
              : {}),
          },
        });
        assertV2Identity(current, next);
        await publishRecord(jobPath, next);
        return {
          ok: true,
          disposition: rejoinsInterruptedAttempt ? 'replay' : 'accepted',
          record: next,
        } as const;
      });
    },
  };
}
