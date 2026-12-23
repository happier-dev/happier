import type { BuiltinWorkflowIdV1 } from '@happier-dev/protocol/workflows/builtins/catalog';
import type { WorkflowProjectTargetV1 } from '@happier-dev/protocol/workflows';
import type { WorkflowTriggerAddRequestV1, WorkflowTriggerSetV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import type { ReviewReviewerSelectionV1 } from '@happier-dev/protocol/reviews/reviewStart';
import type { AutomationEventFilterV1 } from '@happier-dev/protocol/automations/automationEventFilterV1';
import {
    matchesAutomationSessionLifecycleFilter,
    projectAutomationSessionLifecycleStructuralConfiguration,
} from '@happier-dev/protocol/automations/automationSessionLifecycle';
import type { SessionTurnV1 } from '@happier-dev/protocol/sessions/turns/sessionTurnV1';
import { projectNativeJsonValueForTransport } from '@happier-dev/protocol/json/strictJsonValue';
import {
  normalizeAuthoredExecutableParticipantSelectionV1,
  type AuthoredExecutableParticipantSelectionV1,
} from '@happier-dev/protocol/discussions/executableParticipants';

import type { AccountTriggerRow } from '@/components/workflows/triggers/accountTriggerRows';
import { buildTriggerDefinition } from '@/components/workflows/triggers/sessionTriggerForm';

/**
 * The review habit is not a store of its own: it is one ordinary trigger that links the built-in review workflow
 * (lab `session-habit`: "It writes the one session trigger that runs the built-in review workflow"). Its reviewers
 * are chosen and saved with it at setup; admission never picks them (ORCH ruling 2026-11-22).
 */
export const REVIEW_HABIT_WORKFLOW_ID =
  'builtin:review-and-converge' satisfies BuiltinWorkflowIdV1;

const TURN_COMPLETED = 'parentTurnCompleted' as const;
const LAUNCH_PROFILE_FIELD = '/launchProfileId';

/** "A turn ends with changes": the lifecycle producer's changed-files fact (P03 U7), never recomputed here. */
const CHANGED_FILES: AutomationEventFilterV1 = Object.freeze({
  v: 1,
  all: [{ op: 'eq' as const, field: '/changedFiles', value: true }],
});

export function readReviewHabitLaunchProfile(filter: AutomationEventFilterV1 | undefined): string | null {
    const clause = filter?.all.find(entry => entry.field === LAUNCH_PROFILE_FIELD && entry.op === 'eq');
    return clause?.op === 'eq' && typeof clause.value === 'string' ? clause.value : null;
}

export function setReviewHabitLaunchProfile(filter: AutomationEventFilterV1, profileId: string | null): AutomationEventFilterV1 {
    const all = filter.all.filter(clause => clause.field !== LAUNCH_PROFILE_FIELD || clause.op !== 'eq');
    if (profileId) all.push({ op: 'eq', field: LAUNCH_PROFILE_FIELD, value: profileId });
    return { v: 1, all };
}

export type ReviewHabitScope =
  | Readonly<{ kind: 'session'; homeId: string; sessionId: string }>
  /** Runs where the reviewer was set up, optionally for Sessions using one launch profile. */
  | Readonly<{ kind: 'account'; project: WorkflowProjectTargetV1; launchProfileId?: string }>;

type ExecutableAddRequest = Exclude<WorkflowTriggerAddRequestV1, Readonly<{ observationOnly: unknown }>>;

export function buildReviewHabitTriggerRequest(scope: ReviewHabitScope,
    reviewers: readonly ReviewReviewerSelectionV1[]): ExecutableAddRequest | null {
    const session = scope.kind === 'session' ? scope : null;
    const launchProfileId = scope.kind === 'account' ? scope.launchProfileId : undefined;
    const filter = launchProfileId
        ? setReviewHabitLaunchProfile(CHANGED_FILES, launchProfileId)
        : CHANGED_FILES;
    const trigger = buildTriggerDefinition({
        when: { kind: 'turnEnds', events: [TURN_COMPLETED], filter,
            ...(session ? { subject: { kind: 'session' as const, serverId: session.homeId, sessionId: session.sessionId } } : {}) },
        enabled: true,
        sessionId: session?.sessionId ?? null,
    });
    if (!trigger || trigger.kind !== 'sessionLifecycle' || reviewers.length === 0) return null;
    return {
        workflow: REVIEW_HABIT_WORKFLOW_ID,
        ...(scope.kind === 'session' ? { lifetimeSession: { sessionId: scope.sessionId } } : { project: scope.project }),
        inputs: { reviewers: projectNativeJsonValueForTransport(reviewers) },
        trigger,
    };
}

/** The habit among a subject's trigger rows: the built-in review, run when a turn completes. */
export function findReviewHabitRow(
  rows: readonly AccountTriggerRow[],
): AccountTriggerRow | null {
  return (
    rows.find(
      (row) =>
        row.attachment?.workflowDefinitionId === REVIEW_HABIT_WORKFLOW_ID &&
        row.attachment.summary.kind === 'sessionLifecycle' &&
        row.attachment.summary.events.includes(TURN_COMPLETED),
    ) ?? null
  );
}

/** An all-sessions habit runs where its reviewer was set up: the reviewer's Machine and chosen folder. */
export function projectReviewHabitPlacement(reviewer: ReviewReviewerSelectionV1): WorkflowProjectTargetV1 | null {
    const place = reviewer.kind === 'model' ? reviewer.launch : reviewer.kind === 'agent' ? reviewer.placement : null;
    if (place?.directory.kind !== 'path') return null;
    return { machineId: place.executionTarget.machineId, directory: place.directory.path };
}

type ReviewHabitLifecycleTrigger = Extract<WorkflowTriggerSetV1['triggers'][number], { kind: 'sessionLifecycle' }>;
type ReviewHabitCandidate = Readonly<{ automationId: string; triggerId: string; enabled: boolean }>;

function findReviewHabitCandidate(
    sets: readonly WorkflowTriggerSetV1[],
    scope: 'account' | 'session',
    matches: (trigger: ReviewHabitLifecycleTrigger, enabled: boolean) => boolean,
): ReviewHabitCandidate | null {
    for (const set of sets) {
        if (set.target?.kind !== 'workflow' || set.target.ref !== REVIEW_HABIT_WORKFLOW_ID) continue;
        if (scope === 'account' && set.scopeSessionId) continue;
        for (const trigger of set.triggers) {
            if (trigger.kind !== 'sessionLifecycle' || !trigger.events.includes(TURN_COMPLETED)) continue;
            if (scope === 'account' && 'subject' in trigger && trigger.subject) continue;
            const enabled = set.enabled && trigger.enabled;
            if (matches(trigger, enabled)) return { automationId: set.automationId, triggerId: trigger.id, enabled };
        }
    }
    return null;
}

/** Find the first all-sessions habit, or the named trigger when re-opening it for editing. */
export function findAccountReviewHabit(sets: readonly WorkflowTriggerSetV1[], triggerId?: string): ReviewHabitCandidate | null {
    return findReviewHabitCandidate(sets, 'account', trigger => triggerId === undefined || trigger.id === triggerId);
}

/** A saved Habit covers this completed turn only if one of its enabled triggers matches. */
export function isSessionReviewHabitOn(
    sessionSets: readonly WorkflowTriggerSetV1[],
    accountSets: readonly WorkflowTriggerSetV1[],
    facts: SessionTurnV1['automationLifecycleFacts'],
): boolean {
    const matchesTurn = (trigger: ReviewHabitLifecycleTrigger, enabled: boolean) => enabled
        && matchesAutomationSessionLifecycleFilter(projectAutomationSessionLifecycleStructuralConfiguration(trigger).filter, facts);
    return Boolean(findReviewHabitCandidate(sessionSets, 'session', matchesTurn)
        ?? findReviewHabitCandidate(accountSets, 'account', matchesTurn));
}

/**
 * Who the saved habit runs: the trigger's own `inputs.reviewers`, chosen and saved at setup, read through the
 * participant owner's normalizer (each carries its Machine, which says where it reviews). Nothing readable is none.
 */
export function readReviewHabitReviewers(
  set: Pick<WorkflowTriggerSetV1, 'context'> | null | undefined,
): readonly AuthoredExecutableParticipantSelectionV1[] {
  const value = set?.context?.inputs?.reviewers;
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) => {
    const selection = normalizeAuthoredExecutableParticipantSelectionV1(entry);
    return selection ? [selection] : [];
  });
}
