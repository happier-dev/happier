import type { StoredCredentials } from '@/persistence';
import type { ReviewRoundBindingV1 } from '@happier-dev/protocol/reviews/reviewRoundBindingV1';
import { readSessionGoalMutationRefusalV1, readSessionWorkStatePrimaryGoalV1, SESSION_GOAL_CONDITIONS_OPEN } from '@happier-dev/protocol/sessions/work/state/sessionWorkStatePrimary';
import type { SessionWorkStateV1 } from '@happier-dev/protocol/sessions/work/state/sessionWorkStateV1';
import { readWorkflowGoalReviewVerdictsV1, readWorkflowGoalReviewSourceV1, type WorkflowGoalReviewRoundReadV1 } from '@happier-dev/protocol/workflows/workflowGoalEvaluationV1';

/** Reads one Review round for the person this Goal call acts for. */
export type ReadGoalReviewRound = (round: ReviewRoundBindingV1) => Promise<WorkflowGoalReviewRoundReadV1>;

/** The Account Actions of this sign-in, at the Home the Goal's Session belongs to. A Session's own executor has no Review read. */
export async function openGoalReviewHost({ credentials, serverId, serverHttpBaseUrl, serverIdentityId }: Readonly<{
  credentials: StoredCredentials; serverId?: string; serverHttpBaseUrl?: string; serverIdentityId?: string;
}>) {
  const [{ createCliActionExecutorFromCredentials }, { resolveServerHttpBaseUrl }] = await Promise.all([
    import('@/session/actions/createCliActionExecutorFromCredentials'), import('@/api/client/serverHttpBaseUrl')]);
  const home: Readonly<{ serverId?: undefined; serverApiUrl?: undefined } | { serverId: string; serverApiUrl: string }>
    = serverId && serverHttpBaseUrl ? { serverId, serverApiUrl: serverHttpBaseUrl } : {};
  const executor = createCliActionExecutorFromCredentials({ credentials, ...home, ...(serverIdentityId ? { serverIdentityId } : {}) });
  return { credentials, serverHttpBaseUrl: serverHttpBaseUrl ?? resolveServerHttpBaseUrl(),
    execute: (...call: Parameters<typeof executor.execute>) => executor.execute(...call) };
}

type GoalRequest = Parameters<typeof readSessionGoalMutationRefusalV1>[2];
type Refusal = Readonly<{ ok: false; errorCode: string; error: string }>;

export function isUnsupportedGoalControlResult(result: unknown): result is { status: 'unsupported'; errorCode?: unknown } {
  return result !== null && typeof result === 'object' && 'status' in result && result.status === 'unsupported';
}

export function refuseGoalReviewCondition(name: string, status: 'met' | 'not_met' | 'not_known', reason: string): Refusal {
  return { ok: false, errorCode: SESSION_GOAL_CONDITIONS_OPEN,
    error: `The Goal stays open. Its Review condition "${name}" ${status === 'not_met' ? 'isn\'t met' : 'wasn\'t checked'}: ${reason}` };
}

/**
 * Whether this Goal call may go on, asking the Reviews its Goal names when only they are left.
 * The ids it returns are read just now and are checked against the Goal again where it is finished.
 */
export async function admitGoalMutationWithReviews(
  workState: SessionWorkStateV1 | null, request: GoalRequest,
  options: Readonly<{ expectedRevision: string | null | undefined; presentPerson: boolean; readRound?: ReadGoalReviewRound }>,
): Promise<Readonly<{ refusal?: Refusal; metReviewConditionIds?: readonly string[] }>> {
  const { expectedRevision, presentPerson, readRound } = options;
  const errorCode = readSessionGoalMutationRefusalV1(workState, expectedRevision, request, presentPerson);
  if (!errorCode) return {};
  const refusal = { ok: false, errorCode, error: errorCode } as const;
  const goal = readSessionWorkStatePrimaryGoalV1(workState);
  if (errorCode !== SESSION_GOAL_CONDITIONS_OPEN || !readRound || !goal?.revision || !goal.conditions) return { refusal };
  const reviewed = goal.conditions.filter(condition => readWorkflowGoalReviewSourceV1(condition)).map(condition => condition.id);
  if (!reviewed.length
    || readSessionGoalMutationRefusalV1(workState, expectedRevision, request, false, reviewed)) return { refusal };
  const { revision, conditions } = goal;
  const verdicts = await readWorkflowGoalReviewVerdictsV1({ revision, conditions }, readRound);
  const open = verdicts.find(verdict => verdict.status !== 'met');
  if (!open) return { metReviewConditionIds: reviewed };
  return { refusal: refuseGoalReviewCondition(conditions.find(condition => condition.id === open.conditionId)?.name ?? open.conditionId,
    open.status, open.detail ?? open.reason ?? errorCode) };
}
