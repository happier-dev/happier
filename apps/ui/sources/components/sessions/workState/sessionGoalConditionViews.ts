import type { SessionGoalConditionAnswerV1, SessionGoalConditionHistoryEntryV1 } from '@happier-dev/protocol/sessions/work/state/sessionWorkStateV1';
import type { WorkflowAcceptedInvocationAddressV1 } from '@happier-dev/protocol/workflows/workflowIdsV1';
import type { WorkflowGoalConditionV1 } from '@happier-dev/protocol/workflows/workflowGoalConditionsV1';

import type { SessionWorkStateItem } from '@/sync/domains/session/workState/sessionWorkStateTypes';
import { t } from '@/text';
import { formatRelativeTime } from '@/utils/time/formatShortRelativeTime';

import type { GoalConditionLineState } from './GoalConditionLines';
import type { SessionGoalConditionDraft, SessionGoalConditionView, SessionGoalPastAnswerView } from './SessionGoalConditions';

type ConditionWords = SessionGoalConditionAnswerV1['condition'];

const TARGET_WORDS = {
    lt: 'goalControl.conditions.targetLt', lte: 'goalControl.conditions.targetLte', eq: 'goalControl.conditions.targetEq',
    gte: 'goalControl.conditions.targetGte', gt: 'goalControl.conditions.targetGt',
} as const;

/** What a condition should be, as the line shows it and as the person edits it. */
export function describeGoalConditionTarget(condition: ConditionWords): string {
    return condition.kind === 'qualitative'
        ? condition.words
        : t(TARGET_WORDS[condition.comparator], { value: `${condition.target} ${condition.unit}` });
}

type MeasuredCondition = Extract<WorkflowGoalConditionV1, { kind: 'measure' }>;

/** The same measure with another number, when the person kept its unit: "At most 200 ms" to "At most 250 ms". */
function readMeasuredTarget(before: MeasuredCondition, target: string): MeasuredCondition | null {
    for (const comparator of ['lte', 'gte', 'lt', 'gt', 'eq'] as const) {
        const [prefix = '', suffix = ''] = t(TARGET_WORDS[comparator], { value: '\n' }).split('\n');
        const words = target.toLocaleLowerCase();
        if (!words.startsWith(prefix.toLocaleLowerCase()) || !words.endsWith(suffix.toLocaleLowerCase())) continue;
        const value = target.slice(prefix.length, target.length - suffix.length).trim();
        if (!value.endsWith(before.unit)) continue;
        const number = value.slice(0, value.length - before.unit.length).trim();
        if (!/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/u.test(number)) continue;
        return { ...before, comparator, target: number, precision: Math.max(before.precision, number.split('.')[1]?.length ?? 0) };
    }
    return null;
}

/**
 * What stands behind an answer, or what is still missing for one. Only an agent's own reason is shown as it was
 * written: the host's reasons for a measurement or for somebody else's confirmation are facts, said here in the
 * reader's language.
 */
function describeAnswer(
    answer: SessionGoalConditionAnswerV1 | undefined,
    kind: ConditionWords['kind'],
    proof: WorkflowGoalConditionV1['proof'] | undefined,
): string | undefined {
    if (answer?.coverage) return t('goalControl.conditions.covered', { passed: answer.coverage.passed, total: answer.coverage.total });
    if (answer?.value) return `${answer.value.value} ${answer.value.unit}`;
    if (answer?.verdict === 'met' && (proof === 'independent' || proof === 'person')) return undefined;
    if (answer?.evidenceReason === 'opinion_disagreed') return t('goalControl.standing.secondOpinion');
    if (answer === undefined || answer.verdict === 'not_known') {
        if (kind === 'measure') return t('goalControl.conditions.noMeasurement');
        if (proof === 'person') return t('goalControl.conditions.needsPerson');
        if (proof === 'independent' && answer) return t('goalControl.conditions.needsSecondAgent');
    }
    return kind === 'measure' ? undefined : answer?.reason;
}

function answerState(
    answer: SessionGoalConditionAnswerV1 | undefined,
    kind: ConditionWords['kind'],
    proof?: WorkflowGoalConditionV1['proof'],
): GoalConditionLineState {
    const state = answer?.verdict === 'met' ? { kind: 'met', label: t('goalControl.conditions.met') } as const
        : answer?.verdict === 'not_met' ? { kind: 'notMet', label: t('goalControl.conditions.notMet') } as const
        : { kind: 'notKnown', label: t('goalControl.conditions.notKnown') } as const;
    const detail = describeAnswer(answer, kind, proof);
    return detail === undefined ? state : { ...state, detail };
}

/**
 * The Goal's conditions as lines. Only an answer to the Goal as it reads now counts; what an earlier wording was
 * told stands below, newest first.
 */
export function buildSessionGoalConditionViews(
    goal: SessionWorkStateItem,
    openInvocation: (invocation: WorkflowAcceptedInvocationAddressV1) => void,
    now: number = Date.now(),
): Readonly<{ items: readonly SessionGoalConditionView[]; past: readonly SessionGoalPastAnswerView[] }> {
    const items = (goal.conditions ?? []).map((condition): SessionGoalConditionView => {
        const answer = goal.conditionAnswers?.find(candidate => candidate.conditionId === condition.id && candidate.revision === goal.revision);
        return {
            id: condition.id, name: condition.name, target: describeGoalConditionTarget(condition), state: answerState(answer, condition.kind, condition.proof),
            ...(answer ? { onOpen: () => openInvocation(answer.invocation) } : {}),
            ...(answer?.verdict === 'not_known' ? { stuck: true as const } : {}),
        };
    });
    const earlier: readonly SessionGoalConditionHistoryEntryV1[] = goal.conditionHistory ?? [];
    const current = new Set((goal.conditions ?? []).map(condition => condition.id));
    // The last thing kept about a condition that is gone is what the Goal no longer says.
    const lastKept = new Map(earlier.map((entry, index) => [entry.answer?.conditionId ?? entry.conditionId, index]));
    const past = earlier.map((entry, index): SessionGoalPastAnswerView => {
        const conditionId = entry.answer?.conditionId ?? entry.conditionId;
        const leftOut = conditionId !== undefined && !current.has(conditionId) && lastKept.get(conditionId) === index ? { leftOut: true as const } : {};
        const when = formatRelativeTime(entry.changedAt, now);
        const reason = entry.reason === undefined ? {} : { reason: entry.reason };
        if (entry.answer === undefined) {
            return {
                id: `${entry.conditionId}-${index}`, name: entry.condition.name, target: describeGoalConditionTarget(entry.condition),
                state: answerState(undefined, entry.condition.kind),
                changed: t('goalControl.conditions.removed', { when }), ...leftOut, ...reason,
            };
        }
        const { answer } = entry;
        return {
            id: `${answer.conditionId}-${index}`, name: answer.condition.name, target: describeGoalConditionTarget(answer.condition),
            state: answerState(answer, answer.condition.kind), changed: t(leftOut.leftOut ? 'goalControl.conditions.removed' : 'goalControl.conditions.changed', { when }), ...leftOut, ...reason,
            onOpen: () => openInvocation(answer.invocation),
        };
    }).reverse();
    return { items, past };
}

export function goalConditionDrafts(goal: SessionWorkStateItem | null): readonly SessionGoalConditionDraft[] {
    return (goal?.conditions ?? []).map(condition => ({ id: condition.id, name: condition.name, target: describeGoalConditionTarget(condition) }));
}

/** The list to save, or null when the person changed nothing. A line without words isn't a condition. */
export function goalConditionsFromDrafts(
    saved: readonly WorkflowGoalConditionV1[],
    drafts: readonly SessionGoalConditionDraft[],
): readonly WorkflowGoalConditionV1[] | null {
    const conditions = drafts.flatMap((draft): readonly WorkflowGoalConditionV1[] => {
        const name = draft.name.trim();
        const target = draft.target.trim();
        const before = saved.find(condition => condition.id === draft.id);
        if (before && before.name === name && describeGoalConditionTarget(before) === target) return [before];
        if (!name && !target) return [];
        const measured = before?.kind === 'measure' ? readMeasuredTarget(before, target) : null;
        // Any other words for a measured target are words the agent reads.
        return [measured ? { ...measured, name: name || measured.name }
            : { id: draft.id, name: name || target, kind: 'qualitative', words: target || name,
                mustStay: before?.mustStay ?? false, proof: before?.proof ?? 'self' }];
    });
    const changed = conditions.length !== saved.length || conditions.some((condition, index) => condition !== saved[index]);
    return changed ? conditions : null;
}
