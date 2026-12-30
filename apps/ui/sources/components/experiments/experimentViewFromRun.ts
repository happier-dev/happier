import { z } from 'zod/mini';

import type { WorkflowReadingV1 } from '@happier-dev/protocol/workflows/workflowReadingV1';
import type { ExperimentAttempt, ExperimentReading, ExperimentRun, ExperimentStep } from '@/sync/domains/workflows/experimentRun';
import type {
    ExperimentCurrentTry, ExperimentEnd, ExperimentMeasure, ExperimentMustStay, ExperimentReadings, ExperimentStage, ExperimentTry, ExperimentTryOutcome, ExperimentView,
} from './experimentView';
import { createExperimentNumberFormat } from './experimentUnits';
import { isLowerBetter, type ExperimentComparator } from './experimentStartDraft';

/** What the page reads from the accepted results of the starter's own steps. */
const conditionSchema = z.object({
    id: z.string(), name: z.string(), kind: z.string(), mustStay: z.boolean(),
    unit: z.optional(z.string()), measure: z.optional(z.string()), subject: z.optional(z.string()), comparator: z.optional(z.string()), target: z.optional(z.string()),
});
const ruleSchema = z.object({
    conditions: z.array(conditionSchema), goodEnough: z.nullable(conditionSchema), aimFor: z.string(), repeats: z.number(), differentBeginning: z.boolean(),
    previous: z.nullish(z.object({ incumbent: z.optional(z.object({ round: z.number() })) })),
});
const buildSchema = z.object({ idea: z.string(), change: z.string(), lesson: z.string() });
/** Versions side by side have one rule, on the evaluation itself; a path admits its rule anew for every try. */
const comparedRuleSchema = z.object({ conditions: z.array(conditionSchema) });
/** What should get better, in the person's words: every step that reads the rule was given it. */
const objectiveSchema = z.object({ objective: z.string().check(z.minLength(1)) });
const evaluationSchema = z.object({
    outcome: z.optional(z.string()), goodEnough: z.optional(z.boolean()),
    comparison: z.object({ candidates: z.array(z.object({ id: z.string(), comparison: z.string(), reason: z.optional(z.string()),
        measurements: z.optional(z.array(z.object({ conditionId: z.string(), baseline: z.string(), candidate: z.string() }))),
        absolute: z.optional(z.object({ conditions: z.array(z.object({ conditionId: z.string(), status: z.string(), detail: z.optional(z.string()) })) })) })) }),
    /** Which compared version is measured again, and whether the person named it. */
    selectedIndex: z.optional(z.number()), keepVersion: z.optional(z.string()),
});

/** What a measuring command wrote; the reading keeps only that it couldn't be read. */
const commandOutputSchema = z.object({ stdout: z.string(), stderr: z.string() });

type Rule = z.infer<typeof ruleSchema>;
type Condition = z.infer<typeof conditionSchema>;

/** Why a measurement gave no number, with the words that show it: what the command wrote, or what it named instead. */
export type ExperimentReadingProblem = Readonly<{ kind: 'unreadable'; reason: Extract<WorkflowReadingV1, { kind: 'unavailable' }>['reason']; wrote: string | null }>
    | Readonly<{ kind: 'other'; named: string; asked: string }>;

export type ExperimentViewLabels = Readonly<{
    title: string;
    maxTries: number | null;
    spending?: string;
    paused: boolean;
    /** What a try is called before its change has a name. */
    tryName: (order: number) => string;
    /** What an existing version is called: it has a place and a commit, and no idea of its own. */
    versionName: (order: number, revision: string | undefined) => string;
    /** Says that this no longer works, by the name the person gave it. */
    brokeName: (name: string) => string;
    /** Says that the best one was measured again and nobody knows whether it holds. */
    unanswered: string;
    target: (comparator: ExperimentComparator, value: string) => string;
    describeUsage: (attempt: ExperimentAttempt) => string | null;
    describeUnmeasured: (step: Pick<ExperimentStep, 'reason'>) => string | undefined;
    describeReadingProblem: (problem: ExperimentReadingProblem) => string;
    /** Says that this one was measured, and today wasn't. */
    nothingToCompare: string;
}>;

function read<T>(schema: z.ZodMiniType<T>, step: ExperimentStep | undefined): T | undefined {
    const parsed = schema.safeParse(step?.result);
    return parsed.success ? parsed.data : undefined;
}

/** Until the evaluator has answered: the middle one of the readings, as it counts them. */
function middle(values: readonly number[]): number | null {
    if (values.length === 0) return null;
    const sorted = [...values].sort((left, right) => left - right);
    const upper = sorted[Math.floor(sorted.length / 2)]!;
    return sorted.length % 2 === 1 ? upper : (upper + sorted[sorted.length / 2 - 1]!) / 2;
}

const NAMES = ['measure', 'unit', 'subject'] as const;

function readValues(readings: readonly ExperimentReading[], primary: Condition | undefined): readonly number[] {
    return readings.flatMap(({ reading }) => reading.kind === 'value' && NAMES.every((name) => !primary?.[name] || reading[name] === primary[name]) ? [reading.value] : []);
}

/** Why there is no number of what counts, although the command has run. */
function readReadingProblem(readings: readonly ExperimentReading[], step: ExperimentStep | undefined, primary: Condition | undefined, conditions: readonly Condition[]): ExperimentReadingProblem | undefined {
    for (const { reading } of readings) {
        if (reading.kind === 'unavailable') {
            const output = read(commandOutputSchema, step);
            const lines = (reading.reason === 'command_failed' ? output?.stderr || output?.stdout : output?.stdout)?.split('\n').map((line) => line.trim()).filter((line) => line !== '');
            return { kind: 'unreadable', reason: reading.reason, wrote: (reading.reason === 'command_failed' ? lines?.at(-1) : lines?.[0])?.slice(0, 120) ?? null };
        }
        if (conditions.some((condition) => condition.kind === 'measure' && NAMES.every((name) => reading[name] === condition[name]))) continue;
        const other = NAMES.find((name) => primary?.[name] && reading[name] !== primary[name]);
        if (other) return { kind: 'other', named: reading[other], asked: primary![other]! };
    }
    return undefined;
}

/** The version the evaluator settled on: the one it kept, else the one it had measured again, else the best so far. */
function isPicked(run: ExperimentRun, attempt: ExperimentAttempt, evaluation: Evaluation | undefined): boolean {
    const has = (address: Readonly<{ invocationRecordId: string }>) => attempt.readings.some(({ source }) => source.invocation.invocationRecordId === address.invocationRecordId);
    const { keptVersion: kept, confirmation } = run;
    if (kept.status === 'kept') return (attempt.revision ?? attempt.readings[0]?.source.revision) === kept.revision;
    if (confirmation?.chosenReadings.length) return confirmation.chosenReadings.some(({ source }) => has(source.invocation));
    if (evaluation?.selectedIndex !== undefined) return attempt.scope.index === evaluation.selectedIndex;
    return run.mode === 'improve' && [...run.attempts].reverse().find((item) => read(evaluationSchema, item.evaluation)?.outcome === 'gain') === attempt;
}

export const readExperimentAttemptId = ({ scope }: ExperimentAttempt) => `${scope.blockId}:${scope.index}`;

function toNumber(value: string | undefined): number | null {
    const parsed = value === undefined || value.trim() === '' ? Number.NaN : Number(value);
    return Number.isFinite(parsed) ? parsed : null;
}

const COMPARATORS: readonly ExperimentComparator[] = ['lt', 'lte', 'gte', 'gt'];

function createMeasure(rule: Rule | undefined, primary: Condition | undefined, unit: string | undefined, labels: ExperimentViewLabels): ExperimentMeasure {
    const comparator = COMPARATORS.find((known) => known === primary?.comparator) ?? 'lt';
    const lowerIsBetter = isLowerBetter(comparator);
    const { format, formatBare, formatSpelled } = createExperimentNumberFormat(unit);
    return {
        lowerIsBetter, format, formatBare, formatSpelled,
        target: rule?.goodEnough ? toNumber(rule.goodEnough.target) : null,
        targetIncluded: comparator === 'lte' || comparator === 'gte',
        aim: toNumber(rule?.aimFor),
        formatChange: (from, to) => `${to < from ? '−' : '+'}${format(Math.abs(to - from))}`,
        formatTarget: (value) => labels.target(comparator, format(value)),
    };
}

function readStage(attempt: ExperimentAttempt): ExperimentStage {
    if (attempt.state === 'waiting') return 'needs_you';
    const latest = attempt.evaluation ?? attempt.measurement ?? attempt.build;
    if (latest ? latest.lifecycle === 'waiting_for_capacity' : attempt.state === 'queued') return 'queued';
    if (attempt.evaluation) return 'checking';
    return attempt.measurement ? 'measuring' : 'making';
}

type Evaluation = z.infer<typeof evaluationSchema>;
type Candidate = Evaluation['comparison']['candidates'][number];

/** The verdict on this try: one evaluation answers for one try, or for all versions at once. */
function readCandidate(evaluation: Evaluation | undefined, attempt: ExperimentAttempt, compared: boolean): Candidate | undefined {
    if (!compared) return evaluation?.comparison.candidates[0];
    const ids = new Set(attempt.readings.map(({ source }) => source.invocation.invocationRecordId));
    return evaluation?.comparison.candidates.find((candidate) => ids.has(candidate.id));
}

function readOutcome(candidate: Candidate | undefined, kept: boolean, value: number | null, compared: boolean): ExperimentTryOutcome {
    if (kept) return 'kept';
    if (candidate?.reason === 'guard_failed') return 'broke';
    if (value !== null && candidate?.comparison === 'worse') return 'worse';
    if (value !== null && candidate?.comparison === 'tie') return 'tie';
    // Better than today and still not the one that was chosen.
    return compared && value !== null && candidate?.comparison === 'better' ? 'worse' : 'unmeasured';
}

function readEnd(run: ExperimentRun, reached: boolean, better: boolean, paused: boolean): ExperimentEnd | null {
    if (run.state === 'cancelled') return 'stopped';
    // Nobody knows whether its last step finished, and it doesn't go on: over all the same.
    if (run.state === 'failed' || run.state === 'outcome_uncertain') return 'failed';
    // It broke off. Where it can go on, it is paused; where it can't, this is the end.
    if (run.state === 'interrupted' && !paused) return 'failed';
    if (run.state !== 'succeeded') return null;
    if (reached) return 'reached';
    const outcome = run.endReason && 'outcome' in run.endReason ? run.endReason.outcome : undefined;
    if (outcome?.kind === 'time_limit') return 'time';
    if (outcome?.kind === 'exhausted') return 'tries';
    // The starter tests Good enough, Try One Change, then the Careful miss limit.
    if (outcome?.kind === 'stop_condition' && outcome.arm === 2) return 'stuck';
    return better ? 'tries' : 'nothing_better';
}

/** Words and numbers for the page. Which try is best, and why one wasn't kept, was decided by the experiment's evaluator. */
export function readExperimentView(run: ExperimentRun, labels: ExperimentViewLabels): ExperimentView {
    const rule = run.attempts.map((attempt) => read(ruleSchema, attempt.rule)).reverse().find((item) => item !== undefined) ?? read(ruleSchema, run.rule);
    const compared = run.mode === 'compare';
    const conditions = rule?.conditions ?? read(comparedRuleSchema, run.rule)?.conditions ?? run.attempts.map((attempt) => comparedRuleSchema.safeParse(attempt.evaluation?.input).data?.conditions).find((item) => item !== undefined) ?? [];
    const primary = rule?.goodEnough ?? conditions.find((condition) => condition.kind === 'measure' && !condition.mustStay);
    const beforeValues = readValues(run.baselineReadings, primary);
    const baselineUnit = run.baselineReadings.flatMap(({ reading }) => reading.kind === 'unavailable' ? [] : [reading.unit])[0];
    const measure = createMeasure(rule, primary, primary?.unit ?? baselineUnit, labels);
    const beforeEstimate = middle(beforeValues);
    let evaluatedBefore: number | null = null;
    // Versions side by side are measured against the first of them.
    const today = compared ? run.attempts.find((attempt) => attempt.scope.index === 0) : undefined;
    const todayStep = run.baseline ?? today?.measurement;
    const problem = (reading: ExperimentReadingProblem | undefined, step: ExperimentStep | undefined) => reading ? labels.describeReadingProblem(reading)
        : step && (step.lifecycle === 'failed' || step.lifecycle === 'cancelled') ? labels.describeUnmeasured(step) : undefined;
    const beforeProblem = beforeEstimate === null ? problem(readReadingProblem(run.baselineReadings.length ? run.baselineReadings : today?.readings ?? [], todayStep, primary, conditions), todayStep) : undefined;
    const confirmed = run.confirmation?.status ?? null;
    // Better in its try, measured again, and the evaluator kept none: nobody knows whether it holds.
    const unanswered = run.keptVersion.status === 'none' && confirmed === 'not_known';
    const confirmation = read(evaluationSchema, run.confirmation);
    const confirmedConditions = confirmation?.comparison.candidates[0]?.absolute?.conditions;
    const confirmedValue = toNumber(confirmation?.comparison.candidates[0]?.measurements?.find((entry) => entry.conditionId === primary?.id)?.candidate);

    const values = new Map<string, Readonly<{ values: readonly number[]; value: number | null }>>();
    const byRound = new Map(run.attempts.map((attempt) => [attempt.scope.index, readExperimentAttemptId(attempt)]));
    const tries: ExperimentTry[] = [];
    let current: ExperimentCurrentTry | null = null;
    let bestId: string | null = null;
    let reached = false;
    let fell = false;
    let chosen = false;

    // The first compared version is the one the others are measured against.
    const attempts = compared ? run.attempts.filter((attempt) => attempt.scope.index > 0) : run.attempts;
    for (const [position, attempt] of attempts.entries()) {
        const id = readExperimentAttemptId(attempt);
        const order = position + 1;
        const admitted = read(ruleSchema, attempt.rule);
        const build = read(buildSchema, attempt.build);
        const incumbent = admitted?.previous?.incumbent;
        const baseId = incumbent ? byRound.get(incumbent.round) ?? null : null;
        const measured = readValues(attempt.readings, primary);
        const evaluation = read(evaluationSchema, attempt.evaluation);
        const candidate = readCandidate(evaluation, attempt, compared);
        const comparedMeasure = candidate?.measurements?.find((entry) => entry.conditionId === primary?.id);
        const value = toNumber(comparedMeasure?.candidate) ?? middle(measured);
        const evaluatedBase = toNumber(comparedMeasure?.baseline);
        if (baseId === null) evaluatedBefore ??= evaluatedBase;
        const base = baseId === null ? { values: beforeValues, value: evaluatedBefore ?? beforeEstimate } : values.get(baseId);
        const baseValue = evaluatedBase ?? base?.value ?? null;
        const baseValues = base?.values ?? [];
        const best = isPicked(run, attempt, evaluation);
        chosen ||= evaluation?.keepVersion !== undefined;
        const again = best && run.confirmation ? readValues(run.confirmation.readings, primary) : [];
        const againValue = again.length > 0 ? confirmedValue ?? middle(again) : null;
        const readings: ExperimentReadings[] = [
            ...(baseValue === null ? [] : [{ label: 'before' as const, value: baseValue, values: baseValues }]),
            ...(value === null ? [] : [{ label: 'with' as const, value, values: measured }]),
            ...(againValue === null ? [] : [{ label: 'again' as const, value: againValue, values: again }]),
        ];
        const name = build?.idea ?? (compared ? attempt.name ?? labels.versionName(order, attempt.revision) : labels.tryName(order));
        const shared = { id, order, name, baseId, readings, begunDifferently: admitted?.differentBeginning === true, ...(build ? { change: build.change } : {}) };
        if (attempt.state === 'queued' || attempt.state === 'running' || attempt.state === 'waiting') {
            current = { ...shared, stage: readStage(attempt), readingsDone: measured.length, readingsTotal: Math.max(admitted?.repeats ?? 1, measured.length) };
            continue;
        }
        const settled = readOutcome(candidate, compared ? best : evaluation?.outcome === 'gain', value, compared);
        const outcome = best && settled === 'kept' && confirmed === 'did_not_hold' ? 'not_confirmed' : settled;
        const didNotHold = outcome === 'not_confirmed';
        const improved = settled === 'kept' && candidate?.comparison !== 'tie' && candidate?.comparison !== 'worse' || compared && outcome === 'worse' && candidate?.comparison === 'better';
        if (best) {
            bestId = didNotHold ? baseId : id;
            fell = didNotHold;
            reached = !didNotHold && (compared || evaluation?.goodEnough === true);
        }
        const mustStay = conditions.filter((condition) => condition.mustStay).map((condition): ExperimentMustStay => {
            const verdict = attempt.conditions.find((entry) => entry.id === condition.id)?.result;
            // What measuring it again found out about the best one counts over what was found first.
            const again = best ? confirmedConditions?.find((entry) => entry.conditionId === condition.id && entry.status !== 'not_known') : undefined;
            const status = again?.status ?? verdict?.status;
            const cases = verdict?.cases?.filter((entry) => entry.status === 'not_met').map((entry) => entry.caseId) ?? [];
            const detail = (again ?? verdict)?.detail ?? cases.join(', ');
            return { id: condition.id, name: condition.name, state: status === 'met' ? 'held' : status === 'not_met' ? 'broke' : 'unknown', ...(detail ? { detail } : {}) };
        });
        const firstBroke = mustStay.find((entry) => entry.state === 'broke');
        const cost = labels.describeUsage(attempt);
        const reason = outcome === 'unmeasured' ? problem(measured.length ? undefined : readReadingProblem(attempt.readings, attempt.measurement, primary, conditions), attempt.measurement) ?? labels.describeUnmeasured(attempt)
            ?? (beforeProblem && measured.length ? labels.nothingToCompare : undefined) : outcome === 'broke' && firstBroke ? labels.brokeName(firstBroke.name)
            : outcome === 'kept' && best && unanswered ? labels.unanswered : undefined;
        values.set(id, { values: measured, value });
        tries.push({
            ...shared, value: outcome === 'unmeasured' ? null : didNotHold ? againValue ?? value : value, outcome,
            ...(build ? { lesson: build.lesson } : {}), ...(mustStay.length ? { mustStay } : {}), ...(improved ? { improved } : {}),
            ...(attempt.revision ? { revision: attempt.revision.slice(0, 7) } : {}), ...(cost ? { cost } : {}), ...(reason ? { reason } : {}),
        });
    }

    if (compared && fell) {
        // The chosen version didn't hold: the only other one that is better than today is what remains.
        const others = tries.flatMap((item, index) => item.improved && item.outcome !== 'not_confirmed' ? [index] : []);
        if (others.length === 1) {
            tries[others[0]!] = { ...tries[others[0]!]!, outcome: 'kept' };
            bestId = tries[others[0]!]!.id;
        }
    }

    const end = readEnd(run, reached, bestId !== null || fell, labels.paused);
    const endReason = end === 'failed' && run.endReason && 'code' in run.endReason ? labels.describeUnmeasured({ reason: run.endReason }) : undefined;
    const objective = [run.rule, ...run.attempts.map((attempt) => attempt.rule)].map((step) => objectiveSchema.safeParse(step?.input).data?.objective).find((item) => item !== undefined);
    return {
        title: objective ?? labels.title, measure, before: { value: evaluatedBefore ?? beforeEstimate, readings: beforeValues, ...(beforeProblem ? { problem: beforeProblem } : {}) }, tries, current, bestId,
        ...(compared ? { compared } : {}), ...(chosen && !fell ? { chosen } : {}), maxTries: labels.maxTries, reached, paused: labels.paused, end, ...(endReason ? { endReason } : {}), confirmed,
        ...(end === null && run.endReason !== undefined ? { triesOver: true } : {}),
        ...(run.confirmation?.measurementSource === 'independent' ? { confirmedByOwnCheck: true } : {}),
        ...(labels.spending ? { spending: labels.spending } : {}),
    };
}
