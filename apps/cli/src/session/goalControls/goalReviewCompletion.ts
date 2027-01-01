import type { StoredCredentials } from '@/persistence';
import type { ReviewRoundBindingV1 } from '@happier-dev/protocol/reviews/reviewRoundBindingV1';
import { areSessionGoalConditionsMetV1, readCurrentSessionGoalConditionAnswersV1, readSessionGoalMutationRefusalV1, readSessionWorkStatePrimaryGoalV1,
  SESSION_GOAL_CONDITIONS_OPEN, SESSION_GOAL_REVISION_CONFLICT } from '@happier-dev/protocol/sessions/work/state/sessionWorkStatePrimary';
import type { SessionGoalSetRequestV1 } from '@happier-dev/protocol/sessions/work/state/sessionWorkStateRpc';
import type { SessionWorkStateItemV1, SessionWorkStateV1 } from '@happier-dev/protocol/sessions/work/state/sessionWorkStateV1';
import { readWorkflowGoalReviewVerdictsV1, readWorkflowGoalReviewSourceV1, type WorkflowGoalConditionVerdictV1, type WorkflowGoalEvidenceReasonV1,
  type WorkflowGoalReviewRoundReadV1 } from '@happier-dev/protocol/workflows/workflowGoalEvaluationV1';

import { logger } from '@/ui/logger';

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

/**
 * Happier finishes an admitted Goal itself when its Agent's own control can't. Without conditions nothing has compared
 * the request with the Goal yet, so only a plain finish counts: a new objective or budget stays unsupported.
 */
export function finishesGoalForAgent(goal: SessionWorkStateItemV1, request: SessionGoalSetRequestV1, result: unknown): boolean {
  return request.status === 'complete' && isUnsupportedGoalControlResult(result) && (Boolean(goal.conditions?.length)
    || request.objective === undefined && request.tokenBudget === undefined && request.conditions === undefined);
}

const NO_NUMBER = 'there is no number for it yet';
const UNREADABLE_REPORT = 'its script\'s report can\'t be read';
const REPORTS_OTHER = 'its script reports something else now';
const READING_FAILED = 'its number couldn\'t be read';
const CHANGED_SINCE = 'what was checked has changed since, so it has to be checked again';
const NOT_CHECKED = 'it hasn\'t been checked yet';

/** Why a condition is still open, in words for the person or Agent that wanted to finish the Goal. */
const OPEN_BECAUSE = {
  reading_missing: NO_NUMBER, reading_partial: 'its reading is incomplete', reading_truncated: 'its reading is incomplete',
  selection_missing: NOT_CHECKED, check_missing: NOT_CHECKED, skipped: 'its check was skipped', cancelled: 'its check was stopped',
  revision_changed: CHANGED_SINCE, source_changed: CHANGED_SINCE, basis_changed: CHANGED_SINCE, proof_changed: CHANGED_SINCE,
  proof_missing: 'somebody else still has to confirm it', no_access: 'it couldn\'t be read for the person who asked',
  target_missed: 'its number misses the target', check_failed: 'its check failed', opinion_disagreed: 'the second agent doesn\'t agree',
  review_requested_changes: 'its Review asks for changes', person_answered_no: 'a person said no', source_failed: READING_FAILED,
  unit_changed: REPORTS_OTHER, measure_changed: REPORTS_OTHER, subject_changed: REPORTS_OTHER,
  estimate: 'its number is only an estimate', missing_report: 'its script didn\'t report a number',
  malformed_report: UNREADABLE_REPORT, truncated_report: UNREADABLE_REPORT, report_unreadable: UNREADABLE_REPORT,
  command_failed: 'its script failed', revision_unavailable: READING_FAILED, previous_sample_required: 'it needs one more reading to compare with',
  comparison_unavailable: READING_FAILED, counter_reset: 'its counter started again, so it needs another reading', no_calls: NO_NUMBER,
  range_out_of_bounds: READING_FAILED, range_parameters_not_declared: READING_FAILED, period_measure_mapping_required: READING_FAILED,
  mapped_columns_missing: READING_FAILED, measure_not_numeric: READING_FAILED, period_start_unaligned: READING_FAILED, series_unavailable: READING_FAILED,
} satisfies Record<WorkflowGoalEvidenceReasonV1, string>;

/** The same reasons where a Review answers the condition. */
const REVIEW_OPEN_BECAUSE: Partial<Record<WorkflowGoalEvidenceReasonV1, string>> = {
  proof_missing: 'its Review gives no clear answer yet', source_changed: 'what its Review looked at has changed since',
  check_failed: 'its Review still has an open finding',
};

const NO_ONE_NAMED = 'it isn\'t clear for whom its Review should be read';
/** Why a Review couldn't be read, by its reader's own code. */
const REVIEW_UNREAD_BECAUSE: ReadonlyMap<string, string> = new Map([
  ['review_not_found', 'its Review can\'t be found, or the person who asked can\'t open it'],
  ['permission_denied', 'its Review can\'t be read for the person who asked'],
  ['action_account_scope_changed', NO_ONE_NAMED], ['not_authenticated', NO_ONE_NAMED],
  ['review_round_not_admitted', 'its Review doesn\'t have that round'],
]);

function stayOpen(conditions: readonly Readonly<{ name: string; because: string }>[]): Refusal {
  return { ok: false, errorCode: SESSION_GOAL_CONDITIONS_OPEN,
    error: `The Goal stays open. ${conditions.map(({ name, because }) => `"${name}": ${because}`).join('; ')}.` };
}

export function refuseGoalReviewCondition(name: string, { reason, detail }: Pick<WorkflowGoalConditionVerdictV1, 'reason' | 'detail'>): Refusal {
  logger.debug('[SessionGoal] A Review leaves its condition open', { reason, detail });
  const because = reason === 'no_access' ? REVIEW_UNREAD_BECAUSE.get(detail ?? '') ?? 'its Review couldn\'t be read just now'
    : reason ? REVIEW_OPEN_BECAUSE[reason] ?? OPEN_BECAUSE[reason] : NOT_CHECKED;
  return stayOpen([{ name, because }]);
}

/** What a refused change of the Goal says, from what is saved about it. */
function describeRefusal(
  errorCode: NonNullable<ReturnType<typeof readSessionGoalMutationRefusalV1>>, goal: ReturnType<typeof readSessionWorkStatePrimaryGoalV1>,
  expectedRevision: string | null | undefined,
): Refusal {
  if (errorCode === SESSION_GOAL_REVISION_CONFLICT) {
    return { ok: false, errorCode, error: 'The Goal was changed in the meantime. Read it again first.' };
  }
  if (errorCode !== SESSION_GOAL_CONDITIONS_OPEN) {
    return { ok: false, errorCode, error: 'This takes out cases the Goal has to hold. Say why in conditionChangeReason.' };
  }
  if (!goal?.conditions?.length || expectedRevision === undefined) {
    return { ok: false, errorCode, error: 'The Goal stays open. It has conditions: read it first, then finish it with its current revision as expectedRevision.' };
  }
  const answers = readCurrentSessionGoalConditionAnswersV1(goal) ?? [];
  return stayOpen(goal.conditions.filter(condition => !areSessionGoalConditionsMetV1({ ...goal, conditions: [condition] })).map(condition => {
    const { name } = condition;
    if (readWorkflowGoalReviewSourceV1(condition)) return { name, because: 'its Review has to be clear' };
    const own = answers.filter(answer => answer.conditionId === condition.id);
    const check = own.find(answer => 'invocation' in answer);
    if (check && check.verdict !== 'met') {
      const { coverage, evidenceReason, reason } = check;
      return { name, because: coverage && coverage.passed < coverage.total ? `${coverage.passed} of ${coverage.total} cases hold`
        : evidenceReason ? OPEN_BECAUSE[evidenceReason] : reason?.replace(/[.\u3002]$/u, '') ?? 'its last check didn\'t confirm it' };
    }
    if (condition.proof !== 'person') return { name, because: NOT_CHECKED };
    return { name, because: own.some(answer => 'person' in answer && answer.person.answer === 'no')
      ? OPEN_BECAUSE.person_answered_no : 'a person has to confirm it' };
  }));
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
  const goal = readSessionWorkStatePrimaryGoalV1(workState);
  const refusal = describeRefusal(errorCode, goal, expectedRevision);
  if (errorCode !== SESSION_GOAL_CONDITIONS_OPEN || !readRound || !goal?.revision || !goal.conditions) return { refusal };
  const reviewed = goal.conditions.filter(condition => readWorkflowGoalReviewSourceV1(condition)).map(condition => condition.id);
  if (!reviewed.length
    || readSessionGoalMutationRefusalV1(workState, expectedRevision, request, false, reviewed)) return { refusal };
  const { revision, conditions } = goal;
  const verdicts = await readWorkflowGoalReviewVerdictsV1({ revision, conditions }, readRound);
  const open = verdicts.find(verdict => verdict.status !== 'met');
  if (!open) return { metReviewConditionIds: reviewed };
  return { refusal: refuseGoalReviewCondition(conditions.find(condition => condition.id === open.conditionId)?.name ?? open.conditionId, open) };
}
