import type { ScmRevisionRangeV1 } from '@happier-dev/protocol/scm/comparison';
import type { WorkflowExperimentPicturesV1 } from '@happier-dev/protocol/workflows/workflowExperimentV1';
import type { WorkflowItemWorkerRef } from '@/components/workflows/run/workflowInvocationStructure';
import { findExperimentNumber, replaceExperimentNumber } from './experimentUnits';
import type { ExperimentVisitors } from './experimentVisitorView';

/**
 * What the page of one experiment draws. Every value comes from the Run's own invocations
 * (`projectExperimentRun`); this shape only names what a person reads, so no screen scores a try.
 */
export type ExperimentTryOutcome = 'kept' | 'tie' | 'worse' | 'broke' | 'not_confirmed' | 'left_out' | 'unresolved' | 'unmeasured';

export type ExperimentReadings = Readonly<{ label: 'before' | 'with' | 'again'; values: readonly number[]; value: number }>;

export type ExperimentMustStay = Readonly<{ id: string; name: string; state: 'held' | 'broke' | 'unknown' | 'unsure'; detail?: string }>;

/** The exact commits that tie a try to a Project comparison and to any Review of it. */
type ExperimentTryRevision = Readonly<{
    fullRevision?: string;
    reviewComparison?: ScmRevisionRangeV1;
    /** What it looked like before this try and with it, where that can be seen. */
    pictures?: WorkflowExperimentPicturesV1;
    /** Where its Agent works on it, or did, once that has begun. */
    builder?: WorkflowItemWorkerRef;
}>;

export type ExperimentTry = ExperimentTryRevision & Readonly<{
    id: string;
    /** Its place among the tries, from 1. */
    order: number;
    /** The one name it has everywhere; a narrow place shortens it. */
    name: string;
    change?: string;
    lesson?: string;
    /** The best version it was built from and compared with; null is where it started. */
    baseId: string | null;
    /** The baseline measured alongside this try, when it has its own comparison. */
    comparisonBase?: number | null;
    /** Null when there is no valid measurement: it then has a reason and no height. */
    value: number | null;
    outcome: ExperimentTryOutcome;
    /** Why it wasn't kept, in a few words. */
    reason?: string;
    /** What decided it in words of its own, as visitors do in the site's terms: its word, and what it stands on. */
    verdict?: Readonly<{ word: string; said?: string; /** Too few came to say anything. */ few?: true }>;
    /** One answer for each thing that must stay, in the person's own words. */
    mustStay?: readonly ExperimentMustStay[];
    begunDifferently?: boolean;
    readings: readonly ExperimentReadings[];
    cost?: string;
    duration?: string;
    /** Better than what it was compared with, so measuring it once more can confirm it. */
    improved?: boolean;
    /** The commit this version stands on. */
    revision?: string;
}>;

/** `waiting`: made, and another version is being measured. `measured`: it has its number, and its round isn’t judged yet. */
export type ExperimentStage = 'queued' | 'needs_you' | 'making' | 'waiting' | 'measured' | 'measuring' | 'checking' | 'measuring_again';

export type ExperimentCurrentTry = ExperimentTryRevision & Readonly<{
    id: string;
    order: number;
    name: string;
    change?: string;
    baseId: string | null;
    begunDifferently?: boolean;
    stage: ExperimentStage;
    readingsDone: number;
    readingsTotal: number;
    mustStay?: readonly ExperimentMustStay[];
    readings: readonly ExperimentReadings[];
}>;

export type ExperimentEnd = 'reached' | 'tries' | 'money' | 'time' | 'stuck' | 'nothing_better' | 'fell_short' | 'stopped' | 'failed';

export type ExperimentMeasure = Readonly<{
    /** True when a smaller number is better. */
    lowerIsBetter: boolean;
    target: number | null;
    /** What was good enough before, and the last try that was judged by it. */
    targetBefore?: Readonly<{ value: number; order: number }>;
    /** Whether the target itself counts as good enough: "at most 2" does, "under 2" doesn't. */
    targetIncluded: boolean;
    /** What is measured is a time: less of it is faster, more of it slower. */
    isTime?: boolean;
    /** What the person wants it to think about; far away it is written at the edge. */
    aim: number | null;
    format: (value: number) => string;
    /** With its unit in full, for a sentence. */
    formatSpelled: (value: number) => string;
    /** The value without its unit, for a sentence that names the unit once. */
    formatBare: (value: number) => string;
    formatChange: (from: number, to: number) => string;
    formatTarget: (value: number) => string;
}>;

export type ExperimentIdea = Readonly<{ name: string; reason: string | null; group: string | null; /** One of the first that are made, once the list is final. */ goesFirst: boolean }>;

export type ExperimentView = Readonly<{
    /** Versions that stand side by side, each measured against today, instead of a path of tries that build on each other. */
    compared?: boolean;
    /** The person named the version to keep, so it need not be the best one. */
    chosen?: boolean;
    title: string;
    measure: ExperimentMeasure;
    /** With `problem` today has no number, and says why; nothing can be compared then. */
    before: Readonly<{ value: number | null; readings: readonly number[]; problem?: string }>;
    /** A round on another computer measures there what the round before kept, and compares with that: `before` is that number, `value` too. Null with its `reason` when it couldn't be measured. */
    moved?: Readonly<{ value: number | null; reason?: string; sameAsToday: boolean; confirmationStatus?: NonNullable<ExperimentView['confirmed']> }>;
    tries: readonly ExperimentTry[];
    /** The one it is about now; of several versions side by side the one being measured. */
    current: ExperimentCurrentTry | null;
    /** The other versions of its round, in their order. */
    beside?: readonly ExperimentCurrentTry[];
    /** The versions of its round that are still being made, once another one of them is made or over. */
    waitsFor?: readonly ExperimentCurrentTry[];
    /** Really different ideas are looked for; no version has begun. */
    collectsIdeas?: boolean;
    /** What was found to try: the newest list, whether it is still being written, and the names nobody has tried. */
    ideas?: Readonly<{ unfinished: boolean; found: readonly ExperimentIdea[]; untried: readonly string[] }>;
    bestId: string | null;
    maxTries: number | null;
    /** The evaluator's word on the best version, never a comparison made on screen. */
    reached: boolean;
    paused: boolean;
    /** Resume was just pressed: the try it goes on with is `current`. */
    resuming?: true;
    end: ExperimentEnd | null;
    /** Why it had to end early, where the Run says so. */
    endReason?: string;
    /** What the Run itself waits for before anything here can go on: its computer, or the Stop that was asked for. */
    hold?: string;
    /** This try is settled, and the next one waits until the person says how it goes on. */
    asksAfterId?: string;
    /** The time for new tries is over; the one that runs is still finished and measured. */
    lastTry?: boolean;
    /** No further try starts; what is left is measuring the best version again. */
    triesOver?: boolean;
    /** What measuring the best version again said; null when that didn't happen. When it didn't hold, `bestId` is the one before it. */
    confirmed: 'held' | 'did_not_hold' | 'not_known' | null;
    /** The person's own check answered, not the measurement of the tries once more. */
    confirmedByOwnCheck?: boolean;
    spending?: string;
    /** Its answer comes from visitors: a try is then a version of a round, and `order` is that round. */
    visitors?: ExperimentVisitors;
}>;

export const EXPERIMENT_BEFORE_ID = 'before';

/** What a try was judged by: a number that changed later doesn't judge what began before. */
export function readExperimentTryMeasure(measure: ExperimentMeasure, order: number | undefined): ExperimentMeasure {
    const { targetBefore: before } = measure;
    return before !== undefined && order !== undefined && order <= before.order ? { ...measure, target: before.value } : measure;
}

/** What is tried now, in the order of its versions. */
export function listExperimentOpenTries({ current, beside }: Pick<ExperimentView, 'current' | 'beside'>): readonly ExperimentCurrentTry[] {
    return current === null ? [] : beside ? [...beside, current].sort((left, right) => left.order - right.order) : [current];
}

/** The ideas stand where the path will be, until the first versions are being made. */
export function readExperimentIdeaBoard(view: ExperimentView): ExperimentView['ideas'] {
    return view.collectsIdeas && view.tries.length === 0 && view.current === null ? view.ideas : undefined;
}

/** The order of the try that comes next, or null where none does. */
export function readExperimentNextOrder(view: ExperimentView): number | null {
    if (view.end !== null || view.compared || view.triesOver || view.lastTry) return null;
    const done = Math.max(0, ...[...view.tries, ...listExperimentOpenTries(view)].map(({ order }) => order));
    return view.maxTries !== null && done >= view.maxTries ? null : done + 1;
}

/** What it is for, with the number that is good enough now where the words name the one before. */
export function renameExperimentTarget(title: string, { formatBare }: ExperimentMeasure, before: number | null, target: number | null): string {
    if (before === null || target === null || before === target) return title;
    const written = [String(before), formatBare(before)].find((number) => findExperimentNumber(title, number) >= 0);
    return written === undefined ? title : replaceExperimentNumber(title, written, formatBare(target));
}

/** Good enough as it was changed and nobody was judged by yet: it stands beside the number that still counts. */
export function withNextExperimentTarget(view: ExperimentView, target: number | null): ExperimentView {
    const { measure } = view;
    const next = readExperimentNextOrder(view);
    return target === null || measure.target === null || target === measure.target || next === null ? view
        : { ...view, title: renameExperimentTarget(view.title, measure, measure.target, target), measure: { ...measure, target, targetBefore: { value: measure.target, order: next - 1 } } };
}

/** Something speaks against it, so keeping it is the person's own decision: it broke something, or it didn't hold. */
export function isExperimentTryRefused(item: ExperimentTry): boolean {
    return item.outcome === 'broke' || item.outcome === 'not_confirmed';
}

/** What is being tried has a value as soon as it was measured once: the middle of what there is so far. */
export function readExperimentValueSoFar(item: ExperimentCurrentTry): number | null {
    return item.readings.find((reading) => reading.label === 'with')?.value ?? null;
}

/** It helped, and another version of its round helped more. */
export function isExperimentBetterNotBest(item: ExperimentTry): boolean {
    return item.outcome === 'worse' && item.improved === true;
}

/** What broke something carries one red sign everywhere. A number that only didn't hold is quiet. */
export function isExperimentTryBroken(item: ExperimentTry): boolean {
    return item.outcome === 'broke' || item.outcome === 'not_confirmed' && item.mustStay?.some((entry) => entry.state === 'broke') === true;
}

/** What a try measured first and what it measured again, where that alone is why it didn't hold. */
export function readExperimentNotHeld(item: ExperimentTry): Readonly<{ first: number; again: number }> | null {
    const read = (label: ExperimentReadings['label']) => item.readings.find((entry) => entry.label === label)?.value;
    const [first, again] = [read('with'), read('again')];
    return item.outcome === 'not_confirmed' && item.reason === undefined && first !== undefined && again !== undefined ? { first, again } : null;
}

export function readExperimentBestValue(view: ExperimentView): number | null {
    return view.tries.find((item) => item.id === view.bestId)?.value ?? view.before.value;
}

/** A version is kept: it held when it was measured again, or its site was asked to go on with it. */
export function isExperimentVersionKept(view: ExperimentView): boolean {
    return view.end !== null && (view.visitors !== undefined || (view.confirmed === 'held' && view.bestId !== null));
}

/** From which number on what was kept is worse again: what was good enough where it reached that, else the kept number itself. */
export function readExperimentWorseLimit(view: ExperimentView): number | null {
    const { lowerIsBetter, target } = view.measure;
    const kept = readExperimentBestValue(view);
    if (kept === null || target === null) return kept;
    return kept !== target && (kept < target) === lowerIsBetter ? target : kept;
}

export function readExperimentBaseValue(view: ExperimentView, baseId: string | null): number | null {
    return baseId === null ? view.before.value : view.tries.find((item) => item.id === baseId)?.value ?? null;
}

/** What a try was judged against: the best one as it counted then, whatever measuring that one again said later. */
export function readExperimentTryBase(view: ExperimentView, item: ExperimentTry): number | null {
    if (item.comparisonBase !== undefined) return item.comparisonBase;
    return item.readings.find((entry) => entry.label === 'before')?.value ?? readExperimentBaseValue(view, item.baseId);
}

/** The numbers that belong to its two pictures, as far as they were measured. */
export function readExperimentPairValues(view: ExperimentView, item: ExperimentTry | ExperimentCurrentTry): Readonly<{ before: number | null; after: number | null }> {
    return 'outcome' in item ? { before: readExperimentTryBase(view, item), after: item.value }
        : { before: item.readings.find((entry) => entry.label === 'before')?.value ?? readExperimentBaseValue(view, item.baseId), after: readExperimentValueSoFar(item) };
}

/** The small picture of every version that can be a step: what each try looks like, and for Before what the first pictured one started from. */
export function readExperimentStepPictures(view: ExperimentView): Readonly<Record<string, WorkflowExperimentPicturesV1['after']>> | undefined {
    if (view.visitors) return undefined;
    const pictured = [...view.tries, ...listExperimentOpenTries(view)].flatMap(({ id, order, pictures }) => pictures ? [{ id, order, pictures }] : []).sort((left, right) => left.order - right.order);
    return pictured.length === 0 ? undefined : { [EXPERIMENT_BEFORE_ID]: pictured[0]!.pictures.before, ...Object.fromEntries(pictured.map(({ id, pictures }) => [id, pictures.after])) };
}

/** Its number is better than the one it is told against. What is kept beat the start twice, and can still be behind the step below it. */
export function isExperimentGain(view: Pick<ExperimentView, 'measure'>, from: number | null, to: number | null): boolean {
    return from !== null && to !== null && (view.measure.lowerIsBetter ? to < from : to > from);
}

/** Its second measurement is complete; while that one still runs, the number is the first one's alone. */
export function isExperimentMeasuredTwice(view: Pick<ExperimentView, 'confirmed'>, item: ExperimentTry): boolean {
    return view.confirmed !== 'not_known' && item.readings.some((entry) => entry.label === 'again');
}

/** The step a try stands on: what it was built from, or the nearest step below when that one wasn't kept after all. */
export function resolveExperimentStepId(view: ExperimentView, baseId: string | null, isStep: (id: string) => boolean): string {
    for (let id = baseId; id !== null; id = view.tries.find((item) => item.id === id)?.baseId ?? null) if (isStep(id)) return id;
    return EXPERIMENT_BEFORE_ID;
}

/** What stands open beside the path when nobody chose: the one that runs or is asked about, else the one that didn't hold, else the best one, else the last. */
export function resolveExperimentOpenId(view: ExperimentView): string {
    const fell = view.confirmed === 'did_not_hold' ? view.tries.find((item) => item.outcome === 'not_confirmed')?.id : undefined;
    return view.current?.id ?? view.asksAfterId ?? fell ?? view.bestId ?? view.tries.at(-1)?.id ?? EXPERIMENT_BEFORE_ID;
}

export function listExperimentOpenIds(view: ExperimentView): readonly string[] {
    return [EXPERIMENT_BEFORE_ID, ...[...view.tries, ...listExperimentOpenTries(view)].sort((left, right) => left.order - right.order).map((item) => item.id)];
}

/** Versions side by side of which one was better than today, and none was kept: it misses what was asked, nobody could decide it, or it didn't hold. */
export function hasUnkeptBetterVersion(view: Pick<ExperimentView, 'compared' | 'bestId' | 'tries'>): boolean {
    return view.compared === true && view.bestId === null && view.tries.some((item) => item.improved === true || item.outcome === 'not_confirmed');
}

/** It ended before its first try, because what the round before kept couldn't be measured. */
export function isExperimentStartUnmeasured(view: Pick<ExperimentView, 'moved' | 'end'>): boolean {
    return view.end === 'failed' && view.moved?.value === null;
}

/** Nothing is measured yet: the versions of the first round are still being made, and no visitor has seen one. */
export function isBeforeFirstVisitors(view: ExperimentView): boolean {
    return view.end === null && view.visitors !== undefined && !view.visitors.rounds.some((round) => round.shown.length > 0);
}
