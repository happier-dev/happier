import { isActionApprovalDeclinedErrorCode } from '@happier-dev/protocol/actions/actionExecutionResult';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/sameStrictJsonValue';
import type { ReviewRoundBindingV1 } from '@happier-dev/protocol/reviews/reviewRoundBindingV1';
import { areSessionGoalConditionsMetV1, hasRemovedSessionGoalCasesV1, readCurrentSessionGoalConditionAnswersV1 } from '@happier-dev/protocol/sessions/work/state/sessionWorkStatePrimary';
import type { SessionGoalCheckAnswerV1, SessionGoalConditionAnswerV1, SessionGoalConditionHistoryEntryV1 } from '@happier-dev/protocol/sessions/work/state/sessionWorkStateV1';
import { atWorkflowDecimalPrecision, formatWorkflowDecimal, parseWorkflowMeasurementDecimal, type WorkflowExactDecimal } from '@happier-dev/protocol/workflows/workflowDecimalV1';
import { readWorkflowGoalReviewSourceV1, type WorkflowGoalConditionV1, type WorkflowGoalConditionVerdictV1, type WorkflowGoalEvidenceReasonV1, type WorkflowGoalMeasurementSourceV1 } from '@happier-dev/protocol/workflows/workflowGoalConditionsV1';

import type { SessionWorkStateItem } from '@/sync/domains/session/workState/sessionWorkStateTypes';
import { resolveActionExecutionFailureMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';
import type { TranslationKeyNoParams } from '@/text/i18n';
import { formatRelativeTime } from '@/utils/time/formatShortRelativeTime';

import { resolveGoalStatusLabelKey } from './goalActionVisibility';
import type { GoalConditionLineState } from './GoalConditionLines';
import type { SessionGoalConditionDraft, SessionGoalConditionView, SessionGoalPastAnswerView } from './SessionGoalConditions';

type ConditionWords = SessionGoalConditionAnswerV1['condition'];
type WorkflowAcceptedInvocationAddressV1 = SessionGoalCheckAnswerV1['invocation'];

function isGoalPersonAnswer(answer: SessionGoalConditionAnswerV1): answer is Extract<SessionGoalConditionAnswerV1, { person: unknown }> {
    return 'person' in answer;
}

function isGoalCheckAnswer(answer: SessionGoalConditionAnswerV1): answer is SessionGoalCheckAnswerV1 {
    return !isGoalPersonAnswer(answer);
}

function historyConditionId(entry: SessionGoalConditionHistoryEntryV1): string {
    return entry.answer === undefined ? entry.conditionId : entry.answer.conditionId;
}

const TARGET_WORDS = {
    lt: 'goalControl.conditions.targetLt', lte: 'goalControl.conditions.targetLte', eq: 'goalControl.conditions.targetEq',
    gte: 'goalControl.conditions.targetGte', gt: 'goalControl.conditions.targetGt',
} as const;

export type GoalComparator = keyof typeof TARGET_WORDS;
export const GOAL_COMPARATORS: readonly GoalComparator[] = ['lte', 'lt', 'gte', 'gt', 'eq'];

/** "At most 2 s"; without a number, "At most". */
export function describeGoalComparison(comparator: GoalComparator, value = ''): string {
    return t(TARGET_WORDS[comparator], { value }).trim();
}

/** A count needs no word beside it and a share is read in percent. Every other unit is the source's own word. */
const SHOWN_UNITS: ReadonlyMap<string, Readonly<{ sign: string; places: number }>> = new Map([
    ['count', { sign: '', places: 0 }], ['ratio', { sign: '%', places: 2 }],
]);

function movePoint({ units, scale }: WorkflowExactDecimal, places: number): WorkflowExactDecimal {
    const moved = scale - places;
    return moved < 0 ? { units: units * 10n ** BigInt(-moved), scale: 0 } : { units, scale: moved };
}

export function describeGoalUnit(unit: string): string {
    return SHOWN_UNITS.get(unit)?.sign ?? unit;
}

/** A number as people read it, with its unit: "412", "5%", "3.4 s". */
export function writeGoalAmount(number: string, unit: string): string {
    const shown = SHOWN_UNITS.get(unit);
    return shown ? `${number}${shown.sign}` : `${number} ${unit}`;
}

/** The stored number as people read it, and back: 0.05 of a ratio is 5. */
function shownGoalNumber(number: string, unit: string): string {
    const places = SHOWN_UNITS.get(unit)?.places;
    return places ? formatWorkflowDecimal(movePoint(parseWorkflowMeasurementDecimal(number), places)) : number;
}
function storedGoalNumber(number: string, unit: string): string {
    const places = SHOWN_UNITS.get(unit)?.places;
    return places ? formatWorkflowDecimal(movePoint(parseWorkflowMeasurementDecimal(number), -places)) : number;
}

/** What was read or measured, a share to two places. */
export function describeGoalNumber(value: number, unit: string): string {
    const places = SHOWN_UNITS.get(unit)?.places;
    return writeGoalAmount(places
        ? formatWorkflowDecimal(atWorkflowDecimalPrecision(movePoint(parseWorkflowMeasurementDecimal(String(value)), places), 2)) : String(value), unit);
}

/** What a condition should be, as the line shows it and as the person edits it. */
export function describeGoalConditionTarget(condition: ConditionWords): string {
    return condition.kind === 'qualitative'
        ? condition.words
        : describeGoalComparison(condition.comparator, writeGoalAmount(shownGoalNumber(condition.target, condition.unit), condition.unit));
}

const MEASURE_WORDS: ReadonlyMap<string, TranslationKeyNoParams> = new Map([
    ['events', 'deploymentTelemetry.product.cards.events'], ['uniqueActors', 'deploymentTelemetry.product.metrics.visitors'],
    ['visits', 'deploymentTelemetry.product.metrics.visits'], ['bounceRate', 'deploymentTelemetry.product.metrics.bounceRate'],
    ['conversionFromStart', 'deploymentTelemetry.product.metrics.conversionRate'],
]);

/** The script, the command, or what the connected service measures. */
export function describeGoalSourceName(source: WorkflowGoalMeasurementSourceV1): string {
    if (source.kind === 'command') return source.input.command;
    if (source.kind === 'reading') {
        const words = MEASURE_WORDS.get(source.binding.measure);
        return words ? t(words) : source.binding.measure;
    }
    return source.input.selection.kind === 'named' ? source.input.selection.name : source.input.selection.source.target;
}

const DECIMAL = /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/u;
/** Kept finer than anybody writes a target, so a value just over it isn't rounded down to it. */
const COMPARED_DECIMALS = 6;

/** The number as it is stored, however the person's keyboard writes its point; null when it isn't one. */
export function readGoalTargetNumber(target: string): string | null {
    const number = target.trim().replace(',', '.');
    return DECIMAL.test(number) ? number : null;
}

/** Why a number is missing or doesn't count, in the reader's language; undefined where the value says it. */
export function describeGoalReadingProblem(reason: WorkflowGoalEvidenceReasonV1 | undefined, failureCode?: string): string | undefined {
    if (isActionApprovalDeclinedErrorCode(failureCode)) return t('goalControl.conditions.notAllowed');
    if (failureCode === 'project_command_step_failed' || failureCode === 'command_failed') return t('goalControl.conditions.scriptFailed');
    switch (reason) {
        case 'missing_report': return t('goalControl.conditions.noReport');
        case 'malformed_report': case 'truncated_report': case 'report_unreadable': return t('goalControl.conditions.badReport');
        case 'command_failed': return t('goalControl.conditions.scriptFailed');
        case 'unit_changed': case 'measure_changed': case 'subject_changed': return t('goalControl.conditions.reportsOther');
        case 'reading_partial': case 'reading_truncated': return t('goalControl.conditions.incomplete');
        default: return failureCode || reason === 'source_failed' ? t('goalControl.conditions.readingFailed') : undefined;
    }
}

type MeasuredCondition = Extract<WorkflowGoalConditionV1, { kind: 'measure' }>;

/** The same measure with another number, when the person kept its unit: "At most 200 ms" to "At most 250 ms". */
function readMeasuredTarget(before: MeasuredCondition, target: string): MeasuredCondition | null {
    for (const comparator of ['lte', 'gte', 'lt', 'gt', 'eq'] as const) {
        const [prefix = '', suffix = ''] = t(TARGET_WORDS[comparator], { value: '\n' }).split('\n');
        const words = target.toLocaleLowerCase();
        if (!words.startsWith(prefix.toLocaleLowerCase()) || !words.endsWith(suffix.toLocaleLowerCase())) continue;
        const value = target.slice(prefix.length, target.length - suffix.length).trim();
        const unit = describeGoalUnit(before.unit);
        if (!value.endsWith(unit)) continue;
        const written = value.slice(0, value.length - unit.length).trim();
        if (!DECIMAL.test(written)) continue;
        const number = storedGoalNumber(written, before.unit);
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
    answer: SessionGoalCheckAnswerV1 | undefined,
    kind: ConditionWords['kind'],
    proof: WorkflowGoalConditionV1['proof'] | undefined,
    readsSource: boolean,
): string | undefined {
    if (answer?.coverage) return t('goalControl.conditions.covered', { passed: answer.coverage.passed, total: answer.coverage.total });
    if (answer?.value) return describeGoalNumber(answer.value.value, answer.value.unit);
    if (answer?.verdict === 'met' && (proof === 'independent' || proof === 'person')) return undefined;
    if (answer?.evidenceReason === 'opinion_disagreed') return t('goalControl.standing.secondOpinion');
    if (answer === undefined || answer.verdict === 'not_known') {
        if (kind === 'measure') return describeGoalReadingProblem(answer?.evidenceReason, answer?.sourceFailure?.code)
            // Where a number comes from is known; only the first check reads it for the Goal.
            ?? t(answer === undefined && readsSource ? 'goalControl.conditions.notReadYet' : 'goalControl.conditions.noMeasurement');
        if (proof === 'person') return t('goalControl.conditions.needsPerson');
        if (proof === 'independent' && answer) return t('goalControl.conditions.needsSecondAgent');
    }
    return kind === 'measure' ? undefined : answer?.reason;
}

function answerState(
    answer: SessionGoalConditionAnswerV1 | undefined,
    kind: ConditionWords['kind'],
    people: ConditionPeople,
    proof?: WorkflowGoalConditionV1['proof'],
    fewerCases = false,
    readsSource = false,
): GoalConditionLineState {
    if (answer && isGoalPersonAnswer(answer)) {
        const { accountId, answer: said, answeredAt } = answer.person;
        const name = people.nameOf(accountId);
        const when = formatRelativeTime(answeredAt, people.now);
        // A person's no leaves the condition open; nothing has failed.
        if (said === 'no') return { kind: 'notKnown', needsYou: true, label: t('goalControl.conditions.notYet'), detail: [name, when].filter(Boolean).join(', ') };
        const looked = people.isYou?.(accountId) ? t('goalControl.conditions.youLooked')
            : name ? t('goalControl.conditions.theyLooked', { name }) : t('goalControl.conditions.met');
        return { kind: 'met', label: `${looked}, ${when}` };
    }
    const state = answer?.verdict === 'met' ? { kind: 'met', label: t('goalControl.conditions.met') } as const
        : answer?.verdict === 'not_met' ? { kind: 'notMet', label: t('goalControl.conditions.notMet') } as const
        : { kind: 'notKnown', label: t('goalControl.conditions.notKnown') } as const;
    const found = describeAnswer(answer, kind, proof, readsSource);
    // 33 of 33 after a case was taken out isn't the 34 the Goal once asked for.
    const detail = found && fewerCases && answer?.coverage ? t('goalControl.conditions.revisedScope', { covered: found }) : found;
    return {
        ...state,
        ...(detail === undefined ? {} : { detail }),
        ...(state.kind === 'notKnown' && proof === 'person' ? { needsYou: true } : {}),
    };
}

const REVIEW_OPEN_WORDS: Partial<Record<WorkflowGoalEvidenceReasonV1, TranslationKeyNoParams>> = {
    proof_missing: 'goalControl.conditions.reviewUnclear', source_changed: 'goalControl.conditions.reviewOutdated',
    review_requested_changes: 'goalControl.conditions.reviewAsksChanges', check_failed: 'goalControl.conditions.reviewOpenFinding',
};

/** What the Goal's named Reviews say: the last known answers, and the conditions that are read for the first time. */
export type GoalReviewReads = Readonly<{ verdicts: readonly WorkflowGoalConditionVerdictV1[]; reading: readonly string[] }>;

/** What the named Review says and why; one that couldn't be read isn't known, with its owner's reason. */
function reviewState({ status, reason, detail }: Pick<WorkflowGoalConditionVerdictV1, 'status' | 'reason' | 'detail'>): GoalConditionLineState {
    if (status === 'met') return { kind: 'met', label: t('goalControl.conditions.met') };
    const words = reason && REVIEW_OPEN_WORDS[reason];
    const why = words ? t(words) : detail && resolveActionExecutionFailureMessage({ ok: false, errorCode: detail, error: detail }, t('common.requestFailed'));
    return { ...(status === 'not_met' ? { kind: 'notMet', label: t('goalControl.conditions.notMet') } as const
        : { kind: 'notKnown', label: t('goalControl.conditions.notKnown') } as const), ...(why ? { detail: why } : {}) };
}

/** Who answered, as the reader knows them, and the moment the ages are told from. */
export type ConditionPeople = Readonly<{ nameOf: (accountId: string) => string | null; isYou?: (accountId: string) => boolean; now: number }>;

/** Where an answer comes from: the reading that was compared, or the check that gave it. A person's has no run. */
function readGoalAnswerInvocation(answer: SessionGoalCheckAnswerV1): WorkflowAcceptedInvocationAddressV1 {
    const reading = answer.sourceFailure?.invocation
        ?? answer.evidence?.find(reference => reference.kind === 'invocation')?.invocation;
    return answer.condition.kind === 'measure' && reading ? reading : answer.invocation;
}

function goalAnswerLink(
    answer: SessionGoalConditionAnswerV1 | undefined,
    openInvocation: (invocation: WorkflowAcceptedInvocationAddressV1) => void,
    openReview?: (round: ReviewRoundBindingV1) => void,
): { onOpen?: () => void } {
    if (!answer || !isGoalCheckAnswer(answer)) return {};
    const review = answer.evidence?.find(reference => reference.kind === 'review')?.round;
    if (review && openReview && answer.condition.kind === 'qualitative') return { onOpen: () => openReview(review) };
    const invocation = readGoalAnswerInvocation(answer);
    return { onOpen: () => openInvocation(invocation) };
}

/** One headline for the Goal surfaces. The stored standing already considered the required evidence. */
export function projectSessionGoalHeadline(goal: SessionWorkStateItem) {
    const answers = (readCurrentSessionGoalConditionAnswersV1(goal) ?? []).filter(isGoalCheckAnswer);
    const coverage = goal.conditions?.map(condition => answers.find(answer => answer.conditionId === condition.id && answer.coverage)?.coverage)
        .find(value => value !== undefined);
    const status = t(resolveGoalStatusLabelKey(goal));
    const text = coverage ? `${status} · ${t('goalControl.conditions.covered', { passed: coverage.passed, total: coverage.total })}` : status;
    return { text, coverage };
}

/** Everybody whose answer to this Goal is kept. */
export function readGoalConditionPeople(goal: SessionWorkStateItem | null): readonly string[] {
    const answers = [...goal?.conditionAnswers ?? [], ...(goal?.conditionHistory ?? []).map(entry => entry.answer)];
    return [...new Set(answers.flatMap(answer => answer && isGoalPersonAnswer(answer) ? [answer.person.accountId] : []))];
}

/**
 * The Goal's conditions as lines. Only an answer to the Goal as it reads now counts; what an earlier wording was
 * told stands below, newest first. `reviews` is what the named Reviews say now: only that settles their conditions.
 */
export function buildSessionGoalConditionViews(
    goal: SessionWorkStateItem,
    openInvocation: (invocation: WorkflowAcceptedInvocationAddressV1) => void,
    people: ConditionPeople = { nameOf: () => null, now: Date.now() },
    openReview?: (round: ReviewRoundBindingV1) => void,
    { verdicts: reviews, reading }: GoalReviewReads = { verdicts: [], reading: [] },
): Readonly<{ items: readonly SessionGoalConditionView[]; past: readonly SessionGoalPastAnswerView[] }> {
    const currentAnswers = readCurrentSessionGoalConditionAnswersV1(goal) ?? [];
    const earlier: readonly SessionGoalConditionHistoryEntryV1[] = goal.conditionHistory ?? [];
    const metReviews = reviews.filter(review => review.status === 'met').map(review => review.conditionId);
    const reached = areSessionGoalConditionsMetV1(goal, metReviews);
    const items = (goal.conditions ?? []).map((condition): SessionGoalConditionView => {
        const answers = currentAnswers.filter(candidate => candidate.conditionId === condition.id);
        const check = answers.find(isGoalCheckAnswer);
        const said = answers.find(isGoalPersonAnswer);
        // Another condition was changed since: what was said about this one stays readable until it is said again.
        const kept = goal.conditionAnswers?.filter(candidate => candidate.conditionId === condition.id && candidate.revision !== goal.revision);
        const keptSaid = condition.proof === 'person' ? kept?.find(isGoalPersonAnswer) : undefined;
        // A number somebody confirms has to be right as well.
        const answer = condition.kind === 'measure' && check && check.verdict !== 'met' ? check
            : said ?? keptSaid ?? check ?? kept?.find(isGoalCheckAnswer);
        const fewerCases = earlier.some(entry => {
            const id = historyConditionId(entry);
            const scope = entry.answer === undefined ? entry.condition : entry.answer.condition;
            return id === condition.id && entry.reason && hasRemovedSessionGoalCasesV1(scope.caseIds, condition.caseIds);
        });
        const reviewSource = readWorkflowGoalReviewSourceV1(condition);
        const review = reviews.find(candidate => candidate.conditionId === condition.id);
        const verdict = review?.status ?? answer?.verdict;
        // Nothing true can be said before the first read ends, unless a check has said it.
        const loading = reviewSource !== undefined && reading.includes(condition.id) && (answer?.verdict ?? 'not_known') === 'not_known';
        const state: GoalConditionLineState = loading ? { kind: 'notKnown', label: t('common.loading'), loading } : reviewSource ? reviewState(review ?? { status: verdict ?? 'not_known' })
            : answerState(answer, condition.kind, people, condition.proof, fewerCases, condition.kind === 'measure' && condition.source !== undefined);
        const open = loading || areSessionGoalConditionsMetV1({ ...goal, conditions: [condition] }, metReviews) ? undefined
            : state.kind === 'met' && condition.proof !== 'person' ? 'checkedAgain' as const : 'missing' as const;
        return {
            id: condition.id, name: condition.name, target: describeGoalConditionTarget(condition),
            state: state.kind === 'met' && open === 'missing' && !said ? { ...state, needsYou: true } : state,
            ...(open ? { open } : {}),
            ...(answer || review ? {} : { unanswered: true as const }),
            ...(condition.caseIds?.length ? { needsReason: true as const } : {}),
            ...(reviewSource && openReview ? { onOpen: () => openReview(reviewSource.round) } : goalAnswerLink(answer, openInvocation, openReview)),
            // A reached Goal has nothing left to confirm, but a yes too many can still be taken back.
            ...(condition.proof === 'person' && (goal.status !== 'complete' || reached) ? { personAnswer: said?.person.answer ?? null } : {}),
            // Asked and not answered: by a person who hasn't looked, or by a check that couldn't tell.
            ...((verdict === 'not_known' && !loading) || (condition.proof === 'person' && said?.person.answer !== 'yes') ? { stuck: true as const } : {}),
        };
    });
    const current = new Set((goal.conditions ?? []).map(condition => condition.id));
    // The last thing kept about a condition that is gone is what the Goal no longer says. What went with an earlier
    // sentence belonged to another Goal: a new sentence dates the Goal anew.
    const began = goal.createdAt;
    const lastKept = new Map(earlier.map((entry, index) => [historyConditionId(entry), index]));
    const past = earlier.map((entry, index): SessionGoalPastAnswerView => {
        const conditionId = historyConditionId(entry);
        const leftOut = !current.has(conditionId) && lastKept.get(conditionId) === index
            && (began === undefined || entry.changedAt > began) ? { leftOut: true as const } : {};
        const when = formatRelativeTime(entry.changedAt, people.now);
        const reason = entry.reason === undefined ? {} : { reason: entry.reason };
        const changed = t(leftOut.leftOut ? 'goalControl.conditions.removed' : 'goalControl.conditions.changed', { when });
        if (entry.answer === undefined) {
            return {
                id: `${entry.conditionId}-${index}`, name: entry.condition.name, target: describeGoalConditionTarget(entry.condition),
                state: answerState(undefined, entry.condition.kind, people),
                changed, ...leftOut, ...reason,
            };
        }
        const { answer } = entry;
        return {
            id: `${answer.conditionId}-${index}`, name: answer.condition.name, target: describeGoalConditionTarget(answer.condition),
            state: answerState(answer, answer.condition.kind, people), changed, ...leftOut, ...reason,
            ...goalAnswerLink(answer, openInvocation, openReview),
        };
    }).reverse();
    return { items, past };
}

export function goalConditionDrafts(goal: SessionWorkStateItem | null): readonly SessionGoalConditionDraft[] {
    return (goal?.conditions ?? []).map(condition => ({
        id: condition.id, name: condition.name, proof: condition.proof,
        ...(condition.kind === 'qualitative' && 'source' in condition ? { review: condition.source.round } : {}),
        ...(condition.kind === 'measure' && condition.source ? {
            target: condition.source.kind === 'reading' ? shownGoalNumber(condition.target, condition.unit) : condition.target,
            source: { from: condition.source, comparator: condition.comparator, unit: condition.unit,
                measures: condition.measure && condition.subject ? { measure: condition.measure, subject: condition.subject } : null },
        } : { target: describeGoalConditionTarget(condition) }),
    }));
}

/** A number that is read needs something to compare it with; whether it was read yet doesn't matter. */
export function goalConditionDraftsReady(drafts: readonly SessionGoalConditionDraft[]): boolean {
    return drafts.every(draft => !draft.source || (draft.source.unit.trim() !== '' && readGoalTargetNumber(draft.target) !== null));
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
        if (draft.source) {
            const { from, comparator, measures } = draft.source;
            const unit = draft.source.unit.trim();
            const written = readGoalTargetNumber(target);
            if (!unit || written === null) return before ? [before] : [];
            // The same number keeps the digits it was saved with.
            const number = from.kind !== 'reading' ? written
                : before?.kind === 'measure' && before.unit === unit && shownGoalNumber(before.target, unit) === written ? before.target : storedGoalNumber(written, unit);
            const called = name || measures?.measure || describeGoalSourceName(from);
            const criterion = {
                id: draft.id, name: called, kind: 'measure' as const, mustStay: before?.mustStay ?? false, proof: draft.proof,
                ...(before?.caseIds ? { caseIds: before.caseIds } : {}),
                unit, comparator, target: number,
                precision: before?.kind === 'measure' && before.target === number ? before.precision
                    : Math.max(COMPARED_DECIMALS, number.split('.')[1]?.length ?? 0),
            };
            const next: WorkflowGoalConditionV1 = from.kind === 'reading'
                ? { ...criterion, measure: measures?.measure ?? from.binding.measure, subject: measures?.subject ?? from.binding.subject, source: from }
                : { ...criterion, ...measures, source: from };
            return [before && sameStrictJsonValue(before, next) ? before : next];
        }
        if (draft.review) {
            if (!name && !target) return [];
            const next: WorkflowGoalConditionV1 = { id: draft.id, name: name || target, kind: 'qualitative', words: target || name,
                mustStay: before?.mustStay ?? false, proof: 'independent', ...(before?.caseIds ? { caseIds: before.caseIds } : {}),
                source: { kind: 'review', round: draft.review } };
            return [before && sameStrictJsonValue(before, next) ? before : next];
        }
        const sourceTaken = before !== undefined && 'source' in before && before.source !== undefined;
        if (before && !sourceTaken && before.name === name && describeGoalConditionTarget(before) === target) {
            return [before.proof === draft.proof ? before : { ...before, proof: draft.proof }];
        }
        if (!name && !target) return [];
        const measured = before?.kind === 'measure' && !sourceTaken ? readMeasuredTarget(before, target) : null;
        // Any other words for a measured target are words the agent reads.
        return [measured ? { ...measured, name: name || measured.name, proof: draft.proof }
            : { id: draft.id, name: name || target, kind: 'qualitative', words: target || name,
                mustStay: before?.mustStay ?? false, proof: draft.proof,
                ...(before?.caseIds === undefined ? {} : { caseIds: before.caseIds }) }];
    });
    const changed = conditions.length !== saved.length || conditions.some((condition, index) => condition !== saved[index]);
    return changed ? conditions : null;
}

/** One edit of a Goal's conditions, read against the Goal the person saw. Every surface that edits them saves this. */
export function readGoalConditionEdit(goal: SessionWorkStateItem | null, drafts: readonly SessionGoalConditionDraft[] | undefined, reason = '') {
    const saved = goal?.conditions ?? [];
    const conditions = drafts ? goalConditionsFromDrafts(saved, drafts) : null;
    // The Goal's owner keeps why fixed cases stopped counting, and refuses without it.
    const takesOut = conditions === null ? [] : saved
        .filter(before => hasRemovedSessionGoalCasesV1(before.caseIds, conditions.find(condition => condition.id === before.id)?.caseIds))
        .map(condition => condition.name);
    return {
        takesOut,
        ready: goalConditionDraftsReady(drafts ?? []) && (takesOut.length === 0 || reason.trim() !== ''),
        change: conditions === null ? null : {
            conditions: [...conditions],
            ...(goal ? { expectedRevision: goal.revision ?? null } : {}),
            ...(takesOut.length > 0 ? { conditionChangeReason: reason.trim() } : {}),
        },
    };
}
