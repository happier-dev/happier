import {
  isExecutionRunActive,
  type ExecutionRunPublicState,
} from '@happier-dev/protocol/execution/runs/responseSchemas';

import { isMachineUnreachableFailureCode } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { isExecutionRunTargetUnavailable, type ExecutionRunHeaderSnapshot } from '@/sync/runtime/executionRuns/executionRunHeaderReads';

import type { SessionSideQuestionPresentation } from './sessionSideQuestionUiState';

/** What the side question is doing, read from its Run's own lifecycle (never a second UI-only reading). */
export type SideQuestionPhase =
  | 'running'
  | 'answered'
  | 'stopped'
  /** Admission was refused or the Run ended with a typed failure. */
  | 'failed'
  /** The target Machine is offline during admission or a Run read. */
  | 'offline';

/** The chip's 14 px leading mark: the only part of the chip that changes (lab round 3). */
export type SideQuestionChipMark =
  | 'spinner'
  | 'unread'
  | 'question'
  | 'warning';

/** The Run's lean header as its read owner (`executionRunHeaderReads`) last published it. */
export type SideQuestionRunRead = Partial<Pick<ExecutionRunHeaderSnapshot, 'run' | 'unavailable' | 'failed' | 'readFailure'>>;

export type SideQuestionFailure = Pick<
  NonNullable<ExecutionRunPublicState['error']>,
  'code' | 'message' | 'runtimeIssueV1'
>;

export type SideQuestionStatus = Readonly<{
  phase: SideQuestionPhase;
  mark: SideQuestionChipMark;
  /** × stops the Run first while it can still be working (one `execution.run.stop`). */
  dismissStops: boolean;
  /** The Run owner's typed cause, passed through unchanged. */
  failure: SideQuestionFailure | null;
  /** A failed header read, with its typed cause when the reader returned one. */
  readFailure?: SideQuestionFailure | null;
}>;

function resolvePhase(read: SideQuestionRunRead | null): SideQuestionPhase {
  if (read?.unavailable) return 'offline';
  const run = read?.run;
  if (!run && read?.failed) return 'failed';
  // Admitted and not read yet: the Run was just started, so it is working.
  if (!run || run.status === 'running')
    return !run || isExecutionRunActive(run) ? 'running' : 'answered';
  if (run.status === 'succeeded') return 'answered';
  if (run.status === 'cancelled') return 'stopped';
  return 'failed';
}

/**
 * The one reading of a side question's state, shared by its chip and its surface: the phase from the
 * Run's lifecycle, the chip's mark from that phase and the device's unread fact, and whether × stops.
 */
export function resolveSideQuestionStatus(
  presentation: Pick<SessionSideQuestionPresentation, 'unread' | 'refusal'>,
  read: SideQuestionRunRead | null,
  machineOffline = false,
): SideQuestionStatus {
  let phase: SideQuestionPhase;
  if (presentation.refusal) {
    const code = presentation.refusal.failure.errorCode;
    const offline = isMachineUnreachableFailureCode(code)
      || (machineOffline && (code === 'session_inactive' || isExecutionRunTargetUnavailable(code)));
    phase = offline ? 'offline' : 'failed';
  } else {
    phase = resolvePhase(read);
  }
  const mark: SideQuestionChipMark =
    phase === 'running'
      ? 'spinner'
      : phase === 'failed' || phase === 'offline'
        ? 'warning'
        : phase === 'answered' && presentation.unread
          ? 'unread'
          : 'question';
  const failedRunRead = phase === 'failed' && !presentation.refusal && !read?.run;
  return {
    phase,
    mark,
    dismissStops: phase === 'running',
    failure: phase === 'failed' && !presentation.refusal ? (read?.run?.error ?? null) : null,
    ...(failedRunRead ? { readFailure: read?.readFailure ?? null } : {}),
  };
}
