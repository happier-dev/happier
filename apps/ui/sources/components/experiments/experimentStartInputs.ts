import type { VersionComparisonOperandsV1 } from '@happier-dev/protocol/deployments/telemetryAnalyticsV1';
import { WorkflowVisitorComparisonV1Schema } from '@happier-dev/protocol/workflows/workflowVisitorReleaseV1';
import type { WorkflowVisitorAddressV1 } from '@happier-dev/protocol/workflows/workflowVisitorRoundsV1';
import { WorkflowGoalConditionV1Schema, type WorkflowGoalConditionV1 } from '@happier-dev/protocol/workflows/workflowGoalConditionsV1';
import { IMPROVE_THROUGH_EXPERIMENTS_STARTER_ORIGIN } from '@happier-dev/protocol/workflows/workflowStarterOriginV1';
import { WorkflowResolvedInputsV1Schema } from '@happier-dev/protocol/workflows/workflowReferenceV1';
import { WORKFLOW_PREVIOUS_ROUND_CONTEXT_INPUT_V1 } from '@happier-dev/protocol/workflows/workflowStartPreparationV1';
import { z } from 'zod/mini';

import { t } from '@/text';

import {
    EMPTY_EXPERIMENT_START_DRAFT, listExperimentComparisonVersions, readExperimentAim, readExperimentAimTimes, readExperimentNumber,
    type ExperimentAim, type ExperimentStartDraft, type ExperimentStartSubject,
} from './experimentStartDraft';
import { findExperimentNumber, replaceExperimentNumber } from './experimentUnits';
import { initialExperimentVisitorDraft, type ExperimentVisitorDraft } from './experimentVisitorDraft';

type Measured = Extract<WorkflowGoalConditionV1, { kind: 'measure' }>;
type Inputs = Readonly<Record<string, unknown>>;
export type ExperimentVisitorBinding = Readonly<{
    answer: WorkflowVisitorAddressV1;
    goal: VersionComparisonOperandsV1['goal'];
}>;

const HOUR_MS = 3_600_000;
/** Only a start whose answer comes from visitors has these. */
const VISITOR_INPUTS: ReadonlySet<string> = new Set(['answer', 'winner', 'nextRound', 'maxRounds', 'roundDays', 'readingAfterDays', 'endsAtMs', 'visitorDurationMs', 'shares']);

/**
 * The parts of the starter's inputs that the window shows; the others travel through it unchanged. A place that knows
 * only some of them (a Goal, a measured result) says those, and the window asks for the rest.
 */
const inputsSchema = z.object({
    objective: z.optional(z.string()),
    conditions: z.optional(z.array(WorkflowGoalConditionV1Schema)),
    goodEnough: z.optional(z.nullable(WorkflowGoalConditionV1Schema)),
    aimFor: z.optional(z.string()),
    boldness: z.optional(z.enum(['careful', 'big_steps', 'from_scratch'])),
    measurement: z.optional(z.string()),
    confirmation: z.optional(z.string()),
    confirmationReset: z.optional(z.string()),
    mode: z.optional(z.enum(['compare', 'try_one_change', 'keep_trying'])),
    versions: z.optional(z.array(z.object({ revision: z.string(), name: z.optional(z.string()) }))),
    afterRound: z.optional(z.enum(['continue', 'ask_me'])),
    maxTries: z.optional(z.number()),
    maxElapsedMs: z.optional(z.number()),
    note: z.optional(z.string()),
    /** The answer comes from the visitors of this site, in rounds. */
    answer: z.optional(z.object({ kind: z.literal('visitors') })),
    winner: z.optional(z.enum(['person', 'results'])),
    nextRound: z.optional(z.enum(['ask', 'continue'])),
    maxRounds: z.optional(z.number()),
    roundDays: z.optional(z.number()),
    readingAfterDays: z.optional(z.number()),
    endsAtMs: z.optional(z.nullable(z.number())),
    visitorDurationMs: z.nullish(z.number()),
    shares: z.optional(z.array(z.number()).check(z.minLength(2))),
    /** What the site counts, in its own terms: what is good enough has to name the same. */
    comparison: z.optional(z.object({ goal: z.object({ id: z.string(), kind: z.string(), unit: z.string() }) })),
    now: z.optional(z.object({ value: z.union([z.number(), z.string()]), unit: z.string() })),
});

type SiteGoal = Readonly<{ id: string; kind: string; unit: string }>;

const times = (value: number, factor: number) => String(Number((value * factor).toPrecision(12)));

/** The number the window shows: a share of visitors, which the site counts from 0 to 1, stands there as "10 of 100". */
function showTarget(goal: Measured, site: SiteGoal | undefined): string {
    return site?.kind === 'rate' && goal.unit === site.unit ? times(Number(goal.target), 100) : goal.target;
}

function isMeasured(condition: WorkflowGoalConditionV1): condition is Measured {
    return condition.kind === 'measure';
}

/** The agent reads this; a chip becomes the number it stands for, or how many times as good while today isn't measured. */
function describeAim(subject: ExperimentStartSubject, draft: ExperimentStartDraft): string {
    if (draft.aim === 'enough') return '';
    const value = readExperimentAim(subject, draft);
    if (draft.aim === 'own') return value === null ? draft.ownAim : `${draft.ownAim.trim()} ${draft.unit.trim()}`;
    if (value !== null) return `${value} ${draft.unit.trim()}`;
    const times = readExperimentAimTimes(draft.aim);
    return times === null ? '' : `${times} times as good as today`;
}

function readAim(aimFor: string, unit: string): Readonly<{ aim: ExperimentAim; ownAim: string }> {
    const words = aimFor.trim();
    if (words === '') return { aim: 'enough', ownAim: '' };
    const times = /^(2|5|10|100) times as good as today$/.exec(words)?.[1];
    if (times === '2' || times === '5' || times === '10' || times === '100') return { aim: times, ownAim: '' };
    const suffix = ` ${unit}`;
    const number = unit !== '' && words.endsWith(suffix) ? words.slice(0, -suffix.length) : '';
    return { aim: 'own', ownAim: readExperimentNumber(number) === null ? aimFor : number };
}

const StartsExperiment = z.object({ source: z.union([
    z.object({ kind: z.literal('catalog'), workflow: z.literal(IMPROVE_THROUGH_EXPERIMENTS_STARTER_ORIGIN) }),
    z.object({ kind: z.literal('inline'), definition: z.object({ starterOrigin: z.literal(IMPROVE_THROUGH_EXPERIMENTS_STARTER_ORIGIN) }) }),
]) });

/** A start of the experiments starter, by its catalog name or as its own definition. */
export function isExperimentStartRequest(request: unknown): boolean {
    return StartsExperiment.safeParse(request).success;
}

function readVisitors(data: z.output<typeof inputsSchema>, nowMs: number): ExperimentVisitorDraft {
    const usual = initialExperimentVisitorDraft(nowMs);
    const length = { roundDays: data.roundDays ?? usual.roundDays, laterDays: data.readingAfterDays ?? usual.laterDays };
    const maxRounds = data.maxRounds ?? Number(usual.maxRounds);
    const durationMs = data.visitorDurationMs ?? (data.endsAtMs != null && data.endsAtMs > nowMs
        ? data.endsAtMs - nowMs : maxRounds * (length.roundDays + length.laterDays) * 24 * HOUR_MS);
    return { ...length, winner: data.winner ?? usual.winner, next: data.nextRound ?? usual.next, maxRounds: String(maxRounds), shares: data.shares ?? usual.shares,
        durationMs, endsAtMs: nowMs + durationMs };
}

/** What a proposed, earlier or partly known start says, as the window shows it. Null when the window cannot show it whole. */
export function readExperimentStart(inputs: unknown, known?: Readonly<{ heading?: string; now?: number }>, nowMs = Date.now()):
    Readonly<{ subject: ExperimentStartSubject; draft: ExperimentStartDraft }> | null {
    const parsed = inputsSchema.safeParse(inputs);
    if (!parsed.success) return null;
    const { data } = parsed;
    const conditions = data.conditions ?? [];
    const checks = [data.confirmationReset, data.confirmation].filter((command): command is string => command !== undefined && command.trim() !== '');
    const goal = data.goodEnough && isMeasured(data.goodEnough) ? data.goodEnough : conditions.filter(isMeasured).find((condition) => !condition.mustStay);
    if (goal?.comparator === 'eq') return null;
    const objective = data.objective ?? goal?.name ?? '';
    const site = data.answer ? data.comparison?.goal : undefined;
    const target = goal && showTarget(goal, site);
    const unit = site?.kind === 'rate' ? t('visitorVersions.ofHundredPlain') : site?.unit ?? goal?.unit ?? data.now?.unit ?? '';
    const versions = (data.versions ?? []).map((version) => ({ id: version.revision, name: version.name ?? version.revision.slice(0, 7) }));
    return {
        subject: { // Without a number that is good enough the window asks from the beginning; what is known already stands in it.
            heading: goal === undefined ? null : known?.heading ?? (findExperimentNumber(objective, target!) < 0 ? objective : goal.name), now: known?.now ?? null, ...(data.now ? { stated: `${data.now.value} ${data.now.unit}`.trim() } : {}), ...(checks.length ? { checks } : {}), versions, ...(data.answer ? { visitors: {} } : {}) },
        draft: {
            ...EMPTY_EXPERIMENT_START_DRAFT, objective, unit, ...(goal ? { comparator: goal.comparator, goodEnough: target } : {}),
            measurement: data.measurement ?? null, ...(data.aimFor === undefined ? {} : readAim(data.aimFor, unit)), ...(data.boldness ? { boldness: data.boldness } : {}), ...(data.mode ? { way: data.mode } : {}),
            versions: versions.map((version) => version.id),
            ...(data.mode === 'compare' && versions[0] ? { baselineVersion: versions[0].id } : {}),
            mustStay: conditions.filter((condition) => condition.mustStay).map((condition) => condition.name),
            // The experiment ends at a number that is good enough only when it is told one.
            ...(data.goodEnough === null && goal ? { whenEnough: 'go_on' } : {}), ...(data.afterRound ? { afterRound: data.afterRound } : {}), ...(data.maxTries === undefined ? {} : { maxTries: String(data.maxTries) }), ...(data.maxElapsedMs === undefined ? {} : { hours: data.maxElapsedMs / HOUR_MS }), note: data.note ?? '',
            ...(data.answer ? { answerFrom: 'visitors', visitors: readVisitors(data, nowMs) } : {}),
        },
    };
}

const roundBeforeSchema = z.object({ [WORKFLOW_PREVIOUS_ROUND_CONTEXT_INPUT_V1]: z.object({ runId: z.string(), continuation: z.optional(z.object({ replacementComputer: z.optional(z.boolean()) })), replacement: z.optional(z.unknown()) }) });

/** The Run that this round goes on from on another computer; null on the same one, where its numbers still count. Older rounds only say that there was a replacement. */
export function readExperimentRunMovedFrom(inputs: unknown): string | null {
    const before = roundBeforeSchema.safeParse(inputs).data?.[WORKFLOW_PREVIOUS_ROUND_CONTEXT_INPUT_V1];
    return before && (before.continuation?.replacementComputer ?? before.replacement != null) ? before.runId : null;
}

/** The number an experiment is about, as its readings name it. */
export function readExperimentAskedNumber(inputs: unknown) {
    const { data } = inputsSchema.safeParse(inputs);
    const goal = [data?.goodEnough, ...data?.conditions ?? []].find((condition): condition is Measured => condition?.kind === 'measure' && !condition.mustStay);
    if (goal?.measure === undefined || goal.subject === undefined) return null;
    const { measure, subject, unit } = goal;
    return { measure, subject, unit };
}

/** What the experiment improves and the command that measures it, as the start said them. */
export function readExperimentMeasurement(inputs: unknown) {
    const command = inputsSchema.safeParse(inputs).data?.measurement;
    const asked = readExperimentAskedNumber(inputs);
    return asked === null || !command ? null : { command, asked };
}

/** The good-enough number, with as many decimals as were typed. */
function writeGoal(draft: ExperimentStartDraft, from: Measured | undefined, site: SiteGoal | undefined): Measured {
    const typed = readExperimentNumber(draft.goodEnough) ?? 0;
    const share = site?.kind === 'rate';
    const target = share ? times(typed, 0.01) : String(typed);
    const decimals = target.split('.')[1]?.length ?? 0;
    const objective = draft.objective.trim();
    const base: Measured = from ?? {
        kind: 'measure', id: 'goal', name: objective, mustStay: false, proof: 'self', measure: objective, subject: objective, unit: draft.unit.trim(),
        comparator: draft.comparator, target, precision: decimals + 1,
    };
    // A share is compared to a hundredth of a visitor in 100, so 9.6 isn't rounded up to 10.
    return { ...base, comparator: draft.comparator, ...(site ? { measure: site.id } : {}), unit: site?.unit ?? draft.unit.trim(), target, precision: Math.max(base.precision, decimals, share ? 4 : 0) };
}

/** Conditions the person kept stay exactly as they were proposed; new words become a condition somebody else checks. */
function writeMustStay(draft: ExperimentStartDraft, from: readonly WorkflowGoalConditionV1[]): readonly WorkflowGoalConditionV1[] {
    const names = [...new Set(draft.mustStay.map((words) => words.trim()).filter((words) => words !== ''))];
    const ids = new Set(from.map((condition) => condition.id));
    let next = 1;
    return names.map((name) => {
        const kept = from.find((condition) => condition.mustStay && condition.name === name);
        if (kept) return kept;
        while (ids.has(`must-stay-${next}`)) next += 1;
        const id = `must-stay-${next}`;
        ids.add(id);
        return { kind: 'qualitative', id, name, words: name, mustStay: true, proof: 'independent' };
    });
}

/** The starter's inputs with the person's choices; everything the window doesn't show stays as `original` has it. */
export function writeExperimentStartInputs(
    subject: ExperimentStartSubject, draft: ExperimentStartDraft, original: Inputs = {},
    nowMs = Date.now(), timing: 'now' | 'crossing' = 'now', visitorBinding?: ExperimentVisitorBinding,
): Inputs {
    const parsed = inputsSchema.safeParse(original);
    const before = parsed.success ? parsed.data : undefined;
    const goalBefore = before?.conditions?.filter(isMeasured).find((condition) => !condition.mustStay)
        ?? (before?.goodEnough && isMeasured(before.goodEnough) ? before.goodEnough : undefined);
    const visitors = draft.answerFrom === 'visitors' ? draft.visitors : undefined;
    const binding = visitors ? visitorBinding : undefined;
    const site = visitors ? binding?.goal ?? before?.comparison?.goal : undefined;
    const goal = writeGoal(draft, goalBefore, site);
    const words = draft.objective.trim();
    const [shownBefore, shown] = [goalBefore && showTarget(goalBefore, site), showTarget(goal, site)];
    const others = (before?.conditions ?? []).filter((condition) => !condition.mustStay && condition !== goalBefore);
    const versionsBefore = Array.isArray(original.versions) ? original.versions as readonly unknown[] : [];
    const chosen = listExperimentComparisonVersions(subject, draft).flatMap((id) => {
        const kept = versionsBefore.find((version) => typeof version === 'object' && version !== null && 'revision' in version && version.revision === id);
        const known = subject.versions.find((version) => version.id === id);
        return kept !== undefined ? [kept] : known ? [{ revision: known.id, name: known.name, ...(known.invocations ? { invocations: known.invocations } : {}) }] : [];
    });
    return {
        ...Object.fromEntries(Object.entries(original).filter(([key]) => !VISITOR_INPUTS.has(key))),
        ...(binding ? { comparison: {
            ...(WorkflowVisitorComparisonV1Schema.safeParse(original.comparison).data ?? { furtherGoals: [], limits: [] }),
            goal: binding.goal,
        } } : {}),
        ...(visitors ? { answer: binding?.answer ?? original.answer, winner: visitors.winner, nextRound: visitors.next, maxRounds: Number(visitors.maxRounds), roundDays: visitors.roundDays,
            readingAfterDays: visitors.laterDays, ...(timing === 'now' ? { endsAtMs: visitors.endsAtMs }
                : { visitorDurationMs: visitors.durationMs ?? visitors.endsAtMs - nowMs }), shares: visitors.shares } : {}),
        objective: shownBefore === undefined ? words : replaceExperimentNumber(words, shownBefore, shown),
        conditions: [goal, ...others, ...writeMustStay(draft, before?.conditions ?? [])],
        measurement: draft.measurement?.trim() ?? '',
        mode: draft.way,
        versions: draft.way === 'compare' ? chosen : [],
        goodEnough: draft.way === 'keep_trying' && draft.whenEnough === 'go_on' ? null : goal,
        aimFor: draft.way === 'keep_trying' ? describeAim(subject, draft) : '',
        boldness: draft.boldness,
        // A start that never said it keeps the starter's own answer.
        ...(original.afterRound === undefined && draft.afterRound === 'continue' ? {} : { afterRound: draft.way === 'keep_trying' ? draft.afterRound : 'continue' }),
        maxTries: draft.way === 'keep_trying' ? readExperimentNumber(draft.maxTries) ?? 1 : 1,
        maxElapsedMs: draft.way !== 'keep_trying' || draft.when === 'schedule' || draft.endsAtMs === undefined ? draft.hours * HOUR_MS : draft.endsAtMs - nowMs,
        note: draft.note.trim(),
    };
}

/** The inputs of an experiment that a check starts on its own: it goes on by itself, and a person decides what is kept. */
export function writeCheckExperimentInputs(subject: ExperimentStartSubject, draft: ExperimentStartDraft, original?: Inputs, visitorBinding?: ExperimentVisitorBinding) {
    return WorkflowResolvedInputsV1Schema.safeParse(writeExperimentStartInputs(subject, {
        ...draft, way: 'keep_trying', afterRound: 'ask_me',
        ...(draft.visitors ? { visitors: { ...draft.visitors, winner: 'person' } } : {}),
    }, original, undefined, 'crossing', visitorBinding));
}

/** What one experiment was about alone, and not what the next one is about: its versions, what it kept, and what started it. */
const ONE_EXPERIMENT_INPUTS: ReadonlySet<string> = new Set(['versions', 'keepVersion', 'crossing', 'now', WORKFLOW_PREVIOUS_ROUND_CONTEXT_INPUT_V1]);

/** The next experiment with the goal and limits of an earlier one. Null where those can't be shown whole. */
export function writeNextExperimentInputs(inputs: Inputs, visitorBinding?: ExperimentVisitorBinding) {
    const original = Object.fromEntries(Object.entries(inputs).filter(([key]) => !ONE_EXPERIMENT_INPUTS.has(key)));
    const before = readExperimentStart(original);
    return before === null ? null : writeCheckExperimentInputs(before.subject, before.draft, original, visitorBinding).data ?? null;
}
