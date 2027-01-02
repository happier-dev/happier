import { deriveTodoClaimReleaseV1 } from '@happier-dev/plugin-sdk/protocol';
import type { SessionStateV1 } from '@happier-dev/plugin-sdk/ui';

export type TriageTaskClaimReleaseReasonV1 = NonNullable<
  ReturnType<typeof deriveTodoClaimReleaseV1>
>;

type TriageTaskReleaseV1 = Readonly<{ reason: TriageTaskClaimReleaseReasonV1; workflowStep?: true }>;

export type TriageTaskClaimActivityV1 =
  | (Readonly<{ kind: 'released' }> & TriageTaskReleaseV1)
  | Readonly<{ kind: 'held'; activity: 'working' | 'notWorking' | 'unobserved' }>;

/** Only the observed Session of this claim can supply its activity. */
export function readTriageTaskClaimActivityV1(
  claim: Parameters<typeof deriveTodoClaimReleaseV1>[0],
  taskId: string,
  claimant: Readonly<Pick<SessionStateV1, 'taskClaimFacts'> & { workStatus: Pick<SessionStateV1['workStatus'], 'bucket'> }> | undefined,
): TriageTaskClaimActivityV1 {
  const release = readTriageTaskClaimReleaseV1(claim, taskId, claimant?.taskClaimFacts);
  if (release !== null) return { kind: 'released', ...release };
  const exact = claimant?.taskClaimFacts?.workflowPieces?.find(piece => piece.runId === claim.attemptBinding?.runId && piece.taskId === taskId);
  return { kind: 'held', activity: exact ? exact.state === 'working' ? 'working' : 'notWorking'
    : claimant === undefined ? 'unobserved' : claimant.workStatus.bucket === 'working' ? 'working' : 'notWorking' };
}

/**
 * A still-claimed Happier Task's positive release fact, read from its claiming Session's own task-claim facts: the
 * claimed Run ended, or the claim's host went away after the claim. A pending question holds the claim. The list and
 * detail use this observation to offer a versioned replacement.
 */
export function readTriageTaskClaimReleaseV1(
  claim: Parameters<typeof deriveTodoClaimReleaseV1>[0],
  taskId: string,
  facts: SessionStateV1['taskClaimFacts'] | undefined,
): TriageTaskReleaseV1 | null {
  const binding = claim.attemptBinding;
  if (binding === undefined || facts === undefined || facts.questionPending)
    return null;
  const { sessionId, runId } = binding;
  const workflow = runId === undefined ? undefined : facts.terminalWorkflowRuns?.find(run => run.runId === runId);
  if (workflow && !workflow.undoneTaskIds?.includes(taskId)) return null;
  const terminal =
    runId !== undefined && (workflow !== undefined || facts.terminalRunIds?.includes(runId))
      ? deriveTodoClaimReleaseV1(claim, {
          kind: 'run_terminal',
          sessionId,
          runId,
        })
      : null;
  if (terminal !== null) return { reason: terminal, ...(workflow === undefined ? {} : { workflowStep: true }) };
  if (facts.workflowPieces?.some(piece => piece.runId === runId && piece.taskId === taskId)) return null;
  const hostLost = facts.hostLostAt === undefined ? null
    : deriveTodoClaimReleaseV1(claim, { kind: 'host_lost', sessionId, observedAt: facts.hostLostAt });
  return hostLost === null ? null : { reason: hostLost };
}
