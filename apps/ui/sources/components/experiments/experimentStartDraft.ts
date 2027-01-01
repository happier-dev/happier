import type { WorkflowRevisionAddressedReadingV1 } from '@happier-dev/protocol/workflows/workflowReadingV1';

import { readExperimentVisitorProblem, type ExperimentVisitorDraft } from './experimentVisitorDraft';

export type ExperimentVersion = Readonly<{
    id: string;
    /** What the Run calls it. */
    name: string;
    /** How a list shows it where that differs from its name: what it is, and quieter which one. */
    title?: string;
    detail?: string;
    /** It was measured before, by these readings; the Run may use them again. */
    invocations?: readonly WorkflowRevisionAddressedReadingV1['source']['invocation'][];
}>;
/** Versions a place can offer for comparing once it has read them. They belong to its own folder. */
export type ExperimentOfferedVersions = Readonly<{ machineId: string; directory: string; today: string; versions: readonly ExperimentVersion[] }>;
/** Which side of the number is good: "under 2 seconds", "at least 60 of 100". */
export type ExperimentComparator = 'lt' | 'lte' | 'gte' | 'gt';

/** What the place an experiment starts from already knows. The person chooses the rest in the window. */
export type ExperimentStartSubject = Readonly<{
    /** "Get the product page", the sentence the number of the head completes; null when the person says it here. */
    heading: string | null;
    /** How it is today; null until it has been measured. */
    now: number | null;
    /** What the agent that proposes it says it measured, with its unit. Shown, never compared: the Run measures today itself. */
    stated?: string;
    /** What runs besides the measurement: the check of its own that confirms the best one, and what clears up before it. */
    checks?: readonly string[];
    /** The most this number can ever be (100 of 100 visitors); nothing beyond it is offered as an aim. */
    most?: number;
    /** Versions that stand ready to be compared, by name. */
    versions: readonly ExperimentVersion[];
    /** The one that is checked out, among versions that are only offered: it is what the others are compared with, and the person picks those. */
    today?: string;
    /** The only folder whose versions can be compared, while another one is named. */
    comparesIn?: string;
    /** The site whose visitors can decide, and why they can’t now. */
    visitors?: Readonly<{ place?: string; away?: ExperimentVisitorsAway; unit?: string }>;
}>;

export type ExperimentStartSeed = Readonly<{
    draft: Partial<ExperimentStartDraft>;
    subject?: Partial<ExperimentStartSubject>;
    requireComparator?: boolean;
}>;

export type ExperimentWay = 'keep_trying' | 'compare' | 'try_one_change';
export type ExperimentBoldness = 'careful' | 'big_steps' | 'from_scratch';
/** Between two tries: it goes on by itself, or asks. */
/** Once it is good enough: stop there, or go on until a limit is reached. */
export type ExperimentWhenEnough = 'stop' | 'go_on';
export type ExperimentAfterRound = 'continue' | 'ask_me';
export type ExperimentWhen = 'now' | 'schedule';
export type ExperimentAim = 'enough' | '2' | '5' | '10' | '100' | 'own';

/** Why nobody can decide there now, in the words of the Environment’s owner. */
export type ExperimentVisitorsAway = 'not_online' | 'test_running' | 'may_not_publish';
export type ExperimentAnswerSource = 'measurement' | 'visitors';

export type ExperimentStartDraft = Readonly<{
    answerFrom: ExperimentAnswerSource;
    /** What was agreed for visitors; it stays while the other answer is looked at. */
    visitors?: ExperimentVisitorDraft;
    /** What should get better, in the person's words. */
    objective: string;
    comparator: ExperimentComparator;
    goodEnough: string;
    unit: string;
    /** The script that measures it; null when an agent has yet to work that out. */
    measurement: string | null;
    aim: ExperimentAim;
    /** A number, or words ("as fast as it can be"). */
    ownAim: string;
    boldness: ExperimentBoldness;
    way: ExperimentWay;
    /** Compare only: the versions to measure. */
    versions: readonly string[];
    baselineVersion?: string;
    mustStay: readonly string[];
    whenEnough: ExperimentWhenEnough;
    afterRound: ExperimentAfterRound;
    /** A window's own choice: a schedule is saved with the Workflow, not with the inputs. */
    when: ExperimentWhen;
    maxTries: string;
    /** How long it may take: what was proposed, and what a schedule keeps for each of its starts. */
    hours: number;
    /** Until when this one start begins new tries; the window sets it, and Start turns it into how long is left. */
    endsAtMs?: number;
    note: string;
}>;

/** Who answers, once the person changes it. Visitors are counted in the unit of their site, so a number in another one no longer fits. */
export function answerExperimentFrom(answerFrom: ExperimentAnswerSource, subject: Pick<ExperimentStartSubject, 'visitors'>, visitors: ExperimentVisitorDraft): Partial<ExperimentStartDraft> {
    const unit = subject.visitors?.unit;
    return answerFrom === 'visitors' ? { answerFrom, visitors, way: 'keep_trying', ...(unit ? { unit, goodEnough: '' } : {}) }
        : { answerFrom, ...(unit ? { unit: '', goodEnough: '' } : {}) };
}

const AIM_TIMES = { '2': 2, '5': 5, '10': 10, '100': 100 } as const;
export const EXPERIMENT_HOURS = [1, 3, 8, 24] as const;
/** The times on offer are the full hours after these. */
const EXPERIMENT_END_HOURS = [24, 8, 6, 4] as const;

/** Until when a start of now begins new tries: one of the usual times on the full hour, a time that was agreed on elsewhere to the minute. */
export function readExperimentEndsAt(hours: number, nowMs: number): number {
    const end = new Date(nowMs + hours * 3_600_000);
    if (EXPERIMENT_END_HOURS.some((usual) => usual === hours) && end.getTime() !== new Date(end).setMinutes(0, 0, 0)) end.setMinutes(60, 0, 0);
    return end.getTime();
}

/** The times to choose from, the latest first; the chosen one is always among them. */
export function listExperimentEnds(chosenMs: number, nowMs: number): readonly number[] {
    return [...new Set([...EXPERIMENT_END_HOURS.map((hours) => readExperimentEndsAt(hours, nowMs)), chosenMs])].sort((left, right) => right - left);
}

/** The three of these times that stay a choice while it runs: the chosen one, with the next ones before and after it. */
export function listExperimentEndsNear(chosenMs: number, nowMs: number): readonly number[] {
    const ends = listExperimentEnds(chosenMs, nowMs);
    return ends.slice(Math.max(0, Math.min(ends.indexOf(chosenMs) - 1, ends.length - 3))).slice(0, 3);
}

/** A window opened where nothing has been said or measured yet. */
export const EMPTY_EXPERIMENT_START_DRAFT: ExperimentStartDraft = {
    answerFrom: 'measurement', objective: '', comparator: 'lt', goodEnough: '', unit: '', measurement: null, aim: 'enough', ownAim: '', boldness: 'big_steps', way: 'keep_trying',
    versions: [], mustStay: [], whenEnough: 'stop', afterRound: 'continue', when: 'now', maxTries: '12', hours: 8, note: '',
};

export function readExperimentNumber(text: string): number | null {
    const trimmed = text.trim().replace(',', '.');
    const value = trimmed === '' ? Number.NaN : Number(trimmed);
    return Number.isFinite(value) && value >= 0 ? value : null;
}

export function isLowerBetter(comparator: ExperimentComparator): boolean {
    return comparator === 'lt' || comparator === 'lte';
}

function isBetter(draft: ExperimentStartDraft, value: number, than: number): boolean {
    return isLowerBetter(draft.comparator) ? value < than : value > than;
}

/** The number a chip stands for, counted from how it is now. */
export function readExperimentAim(subject: ExperimentStartSubject, draft: ExperimentStartDraft, aim: ExperimentAim = draft.aim): number | null {
    if (aim === 'enough') return readExperimentNumber(draft.goodEnough);
    if (aim === 'own') return readExperimentNumber(draft.ownAim);
    if (subject.now === null) return null;
    const value = isLowerBetter(draft.comparator) ? subject.now / AIM_TIMES[aim] : subject.now * AIM_TIMES[aim];
    return Number(value.toPrecision(2));
}

/** How many times as good a chip asks for. */
export function readExperimentAimTimes(aim: ExperimentAim): number | null {
    return aim === 'enough' || aim === 'own' ? null : AIM_TIMES[aim];
}

/** The aims further away than what is already good enough. A time can be halved; a count has to grow more to be worth a name. */
export function listExperimentAims(subject: ExperimentStartSubject, draft: ExperimentStartDraft): readonly ExperimentAim[] {
    const enough = readExperimentNumber(draft.goodEnough);
    const further = ([isLowerBetter(draft.comparator) ? '2' : '5', '10', '100'] as const).filter((aim) => {
        const value = readExperimentAim(subject, draft, aim);
        // Not measured yet: how far a chip reaches isn't known, so all of them stay possible.
        if (value === null) return subject.most === undefined;
        return enough !== null && isBetter(draft, value, enough) && (subject.most === undefined || value <= subject.most);
    });
    return ['enough', ...further, 'own'];
}

export function listExperimentComparisonVersions(subject: ExperimentStartSubject, draft: ExperimentStartDraft): readonly string[] {
    const known = new Set(subject.versions.map((version) => version.id));
    const selected = [...new Set(draft.versions.filter((id) => known.has(id)))];
    const baseline = draft.baselineVersion;
    return baseline !== undefined && selected.includes(baseline)
        ? [baseline, ...selected.filter((id) => id !== baseline)]
        : selected;
}

export type ExperimentStartProblem =
    'objective_missing' | 'good_enough_missing' | 'good_enough_already' | 'unit_missing' | 'script_missing' | 'aim_not_further' | 'tries_missing' | 'versions_missing' | 'visitors_unplanned' | 'time_over';

/** The one thing to put right before the start, or null. */
export function readExperimentStartProblem(subject: ExperimentStartSubject, draft: ExperimentStartDraft, nowMs = Date.now()): ExperimentStartProblem | null {
    if (draft.objective.trim() === '') return 'objective_missing';
    const enough = readExperimentNumber(draft.goodEnough);
    if (enough === null) return 'good_enough_missing';
    if (subject.now !== null && !isBetter(draft, enough, subject.now)) return 'good_enough_already';
    if (draft.unit.trim() === '') return 'unit_missing';
    const visitors = draft.answerFrom === 'visitors';
    if (visitors && (subject.visitors?.away !== undefined || draft.visitors === undefined || readExperimentVisitorProblem(draft.visitors, nowMs) !== null)) return 'visitors_unplanned';
    if (!visitors && draft.measurement?.trim() === '') return 'script_missing';
    if (!visitors && draft.way === 'keep_trying' && draft.when === 'now' && draft.endsAtMs !== undefined && draft.endsAtMs <= nowMs) return 'time_over';
    if (draft.way === 'compare' && !visitors) return listExperimentComparisonVersions(subject, draft).length < 2 ? 'versions_missing' : null;
    if (draft.way === 'keep_trying' || visitors) {
        if (draft.aim === 'own') {
            const aim = readExperimentNumber(draft.ownAim);
            if (draft.ownAim.trim() === '' || (aim !== null && !isBetter(draft, aim, enough))) return 'aim_not_further';
        }
        const tries = readExperimentNumber(draft.maxTries);
        if (!visitors && (tries === null || !Number.isInteger(tries) || tries < 1)) return 'tries_missing';
    }
    return null;
}
