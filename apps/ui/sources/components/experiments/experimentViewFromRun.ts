import { z } from 'zod/mini';

import { isTerminalAutomationRunStateV3 } from '@happier-dev/protocol/automations/automationRunStateV3';
import { isTerminalWorkflowInvocationLifecycleV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { ScmCommitOidSchema } from '@happier-dev/protocol/scm/commitPublication';
import { ScmRevisionRangeV1Schema } from '@happier-dev/protocol/scm/comparison';
import { WorkflowAcceptedInvocationAddressV1Schema } from '@happier-dev/protocol/workflows/workflowIdsV1';
import type { WorkflowReadingV1 } from '@happier-dev/protocol/workflows/workflowReadingV1';
import type { ExperimentAttempt, ExperimentReading, ExperimentRun, ExperimentStep } from '@/sync/domains/workflows/experimentRun';
import type {
    ExperimentCurrentTry, ExperimentEnd, ExperimentMeasure, ExperimentMustStay, ExperimentReadings, ExperimentStage, ExperimentTry, ExperimentTryOutcome, ExperimentView,
} from './experimentView';
import { renameExperimentTarget } from './experimentView';
import { readWorkflowItemWorkerRef } from '@/components/workflows/run/workflowInvocationStructure';
import type { ExperimentVisitorGoal } from '@/sync/domains/workflows/experimentVisitorRecord';
import { findLast } from '@/utils/findLast';
import { createExperimentNumberFormat, createExperimentShareFormat } from './experimentUnits';
import { isLowerBetter, type ExperimentComparator } from './experimentStartDraft';

/** What the page reads from the accepted results of the starter's own steps. */
const conditionSchema = z.object({
    id: z.string(), name: z.string(), kind: z.string(), mustStay: z.boolean(),
    unit: z.optional(z.string()), measure: z.optional(z.string()), subject: z.optional(z.string()), comparator: z.optional(z.string()), target: z.optional(z.string()), precision: z.optional(z.number()),
});
const ruleSchema = z.object({
    conditions: z.array(conditionSchema), goodEnough: z.nullable(conditionSchema), aimFor: z.string(), repeats: z.number(), differentBeginning: z.boolean(),
    baseRevision: z.optional(z.string()),
    previous: z.nullish(z.object({ incumbent: z.optional(z.object({ round: z.optional(z.number()) })) })),
    round: z.optional(z.number()),
    leftOut: z.optional(z.object({ round: z.number(), reason: z.string() })),
});
const buildSchema = z.object({ idea: z.string(), change: z.string(), lesson: z.string() });
/** Versions side by side have one rule, on the evaluation itself; a path admits its rule anew for every try. */
const comparedRuleSchema = z.object({ conditions: z.array(conditionSchema) });
/** What should get better, in the person's words: every step that reads the rule was given it. */
const objectiveSchema = z.object({ objective: z.string().check(z.minLength(1)) });
/** The number it was started with: a changed one comes beside it and leaves it as it was. */
const startedSchema = z.object({ conditions: z.array(conditionSchema), goodEnough: z.nullish(conditionSchema) });
const versionVerdictSchema = z.object({
    id: z.string(), comparison: z.optional(z.string()), reason: z.optional(z.string()),
    measurements: z.optional(z.array(z.object({ conditionId: z.string(), baseline: z.string(), candidate: z.string() }))),
    absolute: z.optional(z.object({ conditions: z.array(z.object({ conditionId: z.string(), status: z.string(), detail: z.optional(z.string()) })) })),
});
const evaluationSchema = z.object({
    best: z.nullish(WorkflowAcceptedInvocationAddressV1Schema),
    outcome: z.optional(z.string()), goodEnough: z.optional(z.boolean()),
    comparison: z.object({ baseline: z.optional(versionVerdictSchema), candidates: z.array(versionVerdictSchema) }),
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
    /** Resume was pressed, and its computer hasn't taken the Run again yet. */
    resuming?: boolean;
    /** The steps a resumed Run goes on with: their try is the one to follow. */
    resumedInvocationIds?: readonly string[];
    /** What a try is called before its change has a name. */
    tryName: (order: number) => string;
    /** What an existing version is called: it has a place and a commit, and no idea of its own. */
    versionName: (order: number, revision: string | undefined) => string;
    /** Says that this no longer works, by the name the person gave it. */
    brokeName: (name: string) => string;
    /** Says that its number was taken another way, so it doesn't count. */
    measurementChanged: Readonly<{ reason: string; verdict: NonNullable<ExperimentTry['verdict']> }>;
    measurementUnverified: ExperimentViewLabels['measurementChanged'];
    notGoodEnough: (target: string) => string;
    /** Says that nobody could tell whether this still works, by the name the person gave it. */
    unresolvedName: (name: string) => string;
    /** Says that the best one was measured again and nobody knows whether it holds. */
    unanswered: string;
    /** Says that the experiment was over before this one had its number, or before it was compared. */
    endedUnmeasured: string;
    endedUnjudged: string;
    target: (comparator: ExperimentComparator, value: string) => string;
    describeUsage: (attempt: ExperimentAttempt) => string | null;
    /** With the block that stopped, its name says what didn't finish when its reason has no words. */
    describeUnmeasured: (step: Pick<ExperimentStep, 'reason'>, blockId?: string) => string | undefined;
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

const ideaKey = (name: string) => name.trim().toLowerCase();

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

export const readExperimentAttemptId = ({ scope }: ExperimentAttempt) => `${scope.blockId}:${scope.index}`;

function toNumber(value: string | undefined): number | null {
    const parsed = value === undefined || value.trim() === '' ? Number.NaN : Number(value);
    return Number.isFinite(parsed) ? parsed : null;
}

const COMPARATORS: readonly ExperimentComparator[] = ['lt', 'lte', 'gte', 'gt'];

/** The number before the one that counts now, and the last try that began with it. */
function readTargetBefore(run: ExperimentRun, target: number | null): ExperimentMeasure['targetBefore'] {
    const judged = run.attempts.map((attempt, index) => ({ value: toNumber(read(ruleSchema, attempt.rule)?.goodEnough?.target), order: index + 1 }));
    const before = target === null ? undefined : findLast(judged, ({ value }) => value !== null && value !== target);
    return before && { value: before.value!, order: before.order };
}

function createMeasure(rule: Rule | undefined, primary: Condition | undefined, unit: string | undefined, labels: ExperimentViewLabels, visitors: ExperimentVisitorGoal | undefined): ExperimentMeasure {
    const comparator = COMPARATORS.find((known) => known === (visitors ?? primary)?.comparator) ?? 'lt';
    const lowerIsBetter = isLowerBetter(comparator);
    const { format, formatBare, formatSpelled, isTime } = visitors?.share ? createExperimentShareFormat() : createExperimentNumberFormat(visitors?.unit ?? unit);
    return {
        lowerIsBetter, format, formatBare, formatSpelled, ...(isTime ? { isTime } : {}),
        // It is still what the start called good enough where the experiment goes on past it.
        target: visitors ? toNumber(visitors.target) : rule ? toNumber(primary?.target) : null,
        targetIncluded: comparator === 'lte' || comparator === 'gte',
        aim: toNumber(rule?.aimFor),
        // Beside "5 of 100" the change is only its number.
        formatChange: (from, to) => `${to < from ? '−' : '+'}${(visitors?.share ? formatBare : format)(Math.abs(to - from))}`,
        formatTarget: (value) => labels.target(comparator, format(value)),
    };
}

const isOver = (step: ExperimentStep | undefined) => step !== undefined && isTerminalWorkflowInvocationLifecycleV1(step.lifecycle);

/** Where one of several versions of a round is: each is made, measured and changed once more on its own, and only one is measured at a time. */
function readVersionStage(attempt: ExperimentAttempt, measured: number, complete: boolean): ExperimentStage {
    if (attempt.evaluation || attempt.check && !isOver(attempt.check)) return 'checking';
    if (attempt.state === 'completed') return 'measured';
    if (attempt.measurement === undefined) return isOver(attempt.build) ? 'waiting' : attempt.build?.lifecycle === 'waiting_for_capacity' ? 'queued' : 'making';
    if (attempt.refinement && !isOver(attempt.refinement)) return 'making';
    if (complete) return 'measured';
    // Its next sample may wait for a sample of another version; its own measurement has begun all the same.
    return measured === 0 && attempt.measurement.lifecycle === 'waiting_for_capacity' ? 'waiting' : 'measuring';
}

/** The one a person follows: what needs them, else what is being measured or checked, else the first one still being made. */
const FOLLOWED: readonly ExperimentStage[] = ['needs_you', 'measuring', 'checking', 'making', 'queued', 'waiting', 'measured'];

function isResumed(attempt: ExperimentAttempt, resumedInvocationIds: readonly string[]): boolean {
    return [attempt.build, attempt.refinement, attempt.measurement, attempt.check, attempt.evaluation].some((step) => step !== undefined && resumedInvocationIds.includes(step.address.invocationRecordId));
}

function readStage(attempt: ExperimentAttempt, measured: number, repeats: number | undefined): ExperimentStage {
    if (attempt.state === 'waiting') return 'needs_you';
    // Every reading is there: nothing is being measured any more, also before the next step has begun.
    const complete = repeats !== undefined && measured >= repeats;
    if (attempt.scope.roundIndex !== undefined) return readVersionStage(attempt, measured, complete);
    const latest = attempt.evaluation ?? attempt.measurement ?? attempt.build;
    if (latest ? latest.lifecycle === 'waiting_for_capacity' : attempt.state === 'queued') return 'queued';
    if (attempt.evaluation || complete) return 'checking';
    return attempt.measurement ? 'measuring' : 'making';
}

type Evaluation = z.infer<typeof evaluationSchema>;
type Candidate = Evaluation['comparison']['candidates'][number];

/** The verdict on this try: one evaluation answers for one try, or for all versions at once. */
function readCandidate(evaluation: Evaluation | undefined, attempt: ExperimentAttempt, compared: boolean): Candidate | undefined {
    if (!compared && attempt.scope.roundIndex === undefined) return evaluation?.comparison.candidates[0];
    if (compared && attempt.scope.index === 0) return evaluation?.comparison.baseline;
    const ids = new Set(attempt.readings.map(({ source }) => source.invocation.invocationRecordId));
    return evaluation?.comparison.candidates.find((candidate) => ids.has(candidate.id));
}

function roundOf(attempt: ExperimentAttempt): number {
    return attempt.scope.roundIndex ?? attempt.scope.index;
}

function isRoundGain(attempt: ExperimentAttempt, evaluation: Evaluation | undefined): boolean {
    return evaluation?.outcome === 'gain' && (attempt.scope.roundIndex === undefined
        || attempt.readings.some(reading => reading.source.invocation.invocationRecordId === evaluation.best?.invocationRecordId));
}

function readOutcome(candidate: Candidate | undefined, kept: boolean, value: number | null, baseValue: number | null, sideBySide: boolean): ExperimentTryOutcome {
    if (kept) return 'kept';
    // It has its number, and what should have judged it broke off.
    if (!candidate && value !== null && baseValue !== null) return 'unresolved';
    if (candidate?.reason === 'guard_failed') return 'broke';
    if (candidate?.reason === 'measurement_changed' || candidate?.reason === 'measurement_unverified') return 'unresolved';
    if (value !== null && candidate?.reason === 'guard_unresolved') return 'unresolved';
    if (value !== null && candidate?.comparison === 'worse') return 'worse';
    if (value !== null && candidate?.comparison === 'tie') return 'tie';
    // Better than today and still not the one that was chosen.
    return sideBySide && value !== null && candidate?.comparison === 'better' ? 'worse' : 'unmeasured';
}

/** By Stop, or by the answer to the question between two tries. */
function isEndedByPerson(run: ExperimentRun): boolean {
    const outcome = run.state === 'succeeded' && run.endReason && 'outcome' in run.endReason ? run.endReason.outcome : undefined;
    return run.state === 'cancelled' || (outcome?.kind === 'stop_condition' && outcome.arm === 3);
}

/** Nobody knows whether its last step finished, or it broke off where it can't go on: over all the same. */
function isBrokenOff(run: ExperimentRun, paused: boolean): boolean {
    return run.state === 'failed' || run.state === 'outcome_uncertain' || run.state === 'interrupted' && !paused;
}

/** The experiment ended around it: one of its steps was never begun, or was cut off. Its own failure is told by its own reason. */
function isCutOff(attempt: ExperimentAttempt): boolean {
    return attempt.state === 'queued' || attempt.state === 'running' || attempt.state === 'waiting' || attempt.state === 'cancelled'
        || [attempt.build, attempt.measurement, attempt.evaluation].some((step) => step?.lifecycle === 'cancelled');
}

function isGoodEnough(value: number | null, goal: Condition | undefined): boolean {
    const target = toNumber(goal?.target);
    if (value === null || target === null) return false;
    const counted = goal?.precision === undefined ? value : Number(value.toFixed(goal.precision));
    switch (goal?.comparator) {
        case 'lt': return counted < target;
        case 'lte': return counted <= target;
        case 'gt': return counted > target;
        case 'gte': return counted >= target;
        default: return false;
    }
}

function readEnd(run: ExperimentRun, reached: boolean, held: boolean, better: boolean, paused: boolean): ExperimentEnd | null {
    if (run.state === 'cancelled') return 'stopped';
    if (isBrokenOff(run, paused)) return 'failed';
    if (run.state !== 'succeeded') return null;
    if (reached) return 'reached';
    const outcome = run.endReason && 'outcome' in run.endReason ? run.endReason.outcome : undefined;
    if (outcome?.kind === 'time_limit') return 'time';
    if (outcome?.kind === 'exhausted') return 'tries';
    // The starter tests Good enough, Try One Change, then the Careful miss limit.
    if (outcome?.kind === 'stop_condition' && outcome.arm === 2) return 'stuck';
    // Then the answer to its question: the person finished it with the best so far.
    if (outcome?.kind === 'stop_condition' && outcome.arm === 3) return 'stopped';
    // It stopped because its best one was good enough. Measured again it still helped, and is not there yet.
    if (outcome?.kind === 'stop_condition' && outcome.arm === 0 && held) return 'fell_short';
    return better ? 'tries' : 'nothing_better';
}

function findAddressedAttempt(run: ExperimentRun, revision: string | undefined, address: ExperimentRun['best']): ExperimentAttempt | undefined {
    if (revision === undefined || address === undefined) return undefined;
    return run.attempts.find((attempt) => attempt.revision === revision && attempt.readings.some(({ source: { invocation } }) =>
        invocation.runId === address.runId && invocation.invocationRecordId === address.invocationRecordId
        && invocation.invocationAttempt === address.invocationAttempt));
}

/** Versions side by side are named before they are made: by the person, or by the idea each of them was given. */
function readAttemptName(attempt: ExperimentAttempt, compared: boolean, idea: string | undefined): string | undefined {
    return idea ?? (compared || attempt.scope.roundIndex !== undefined ? attempt.name : undefined);
}

/** The number that counts: what is good enough, or what is measured where nothing ends it. */
function findMainCondition(goodEnough: Condition | null | undefined, conditions: readonly Condition[]): Condition | undefined {
    return goodEnough ?? conditions.find((condition) => condition.kind === 'measure' && !condition.mustStay);
}

/** The rule of the latest try, what it asks for, and which of that is the number that counts. */
function readRule(run: ExperimentRun) {
    const rule = run.attempts.map((attempt) => read(ruleSchema, attempt.rule)).reverse().find((item) => item !== undefined) ?? read(ruleSchema, run.rule);
    const conditions = rule?.conditions ?? read(comparedRuleSchema, run.rule)?.conditions ?? run.attempts.map((attempt) => comparedRuleSchema.safeParse(attempt.evaluation?.input).data?.conditions).find((item) => item !== undefined) ?? [];
    return { rule, conditions, primary: findMainCondition(rule?.goodEnough, conditions) };
}

/** The second measurement replaces the readings of the exact kept try, whether it held or not. */
export function readExperimentVersionReadings(run: ExperimentRun, attempt: ExperimentAttempt): readonly ExperimentReading[] {
    const { keptVersion, confirmation } = run;
    if (keptVersion.status === 'kept' && confirmation && confirmation.status !== 'not_known'
        && findAddressedAttempt(run, keptVersion.revision, run.best) === attempt
        && findAddressedAttempt(run, confirmation.revision, confirmation.chosen?.source.invocation) === attempt) {
        return confirmation.readings;
    }
    return attempt.readings;
}

/** The version an experiment ended with, by its name, its number and the readings that number came from. */
export function readKeptExperimentVersion(run: ExperimentRun) {
    if (run.keptVersion.status !== 'kept') return undefined;
    const { revision, confirmationStatus } = run.keptVersion;
    const attempt = findAddressedAttempt(run, revision, run.best);
    if (!attempt) return undefined;
    const { primary } = readRule(run);
    const readings = readExperimentVersionReadings(run, attempt).filter(({ source }) => source.revision === revision);
    const measured = readings.flatMap(({ reading }) => reading.kind === 'value' && (!primary || reading.measure === primary.measure) ? [reading] : []);
    // Without its rule nobody knows which of several numbers counted.
    const value = new Set(measured.map(({ measure }) => measure)).size === 1 ? middle(readValues(readings, primary)) : null;
    return {
        revision,
        confirmationStatus,
        name: readAttemptName(attempt, run.mode === 'compare', read(buildSchema, attempt.build)?.idea),
        value: value === null ? undefined : createExperimentNumberFormat(primary?.unit ?? measured[0]?.unit).format(value),
        invocations: readings.map(({ source }) => source.invocation),
    };
}

/** Words and numbers for the page. Which try is best, and why one wasn't kept, was decided by the experiment's evaluator. */
export function readExperimentView(run: ExperimentRun, labels: ExperimentViewLabels, originalCommittedRevision?: string): ExperimentView {
    const { rule, conditions, primary } = readRule(run);
    const compared = run.mode === 'compare';
    // The evaluator compares the tries of a round on another computer with what the round before kept, as it was measured there.
    const retained = compared ? undefined : run.retainedBaseline;
    const retainedValues = readValues(retained?.readings ?? [], primary);
    const beforeValues = retainedValues.length ? retainedValues : readValues(run.baselineReadings, primary);
    const baselineUnit = run.baselineReadings.flatMap(({ reading }) => reading.kind === 'unavailable' ? [] : [reading.unit])[0];
    const latest = createMeasure(rule, primary, primary?.unit ?? baselineUnit, labels, run.visitors?.goal);
    const targetBefore = compared || run.visitors ? undefined : readTargetBefore(run, latest.target);
    const measure = targetBefore ? { ...latest, targetBefore } : latest;
    const beforeEstimate = middle(beforeValues);
    let evaluatedBefore: number | null = null;
    // Versions side by side are measured against the first of them.
    const today = compared ? run.attempts.find((attempt) => attempt.scope.index === 0) : undefined;
    const todayRevision = compared ? today?.revision : originalCommittedRevision ?? run.baselineReadings[0]?.source.revision;
    const todayStep = run.baseline ?? today?.measurement;
    const problem = (reading: ExperimentReadingProblem | undefined, step: ExperimentStep | undefined) => reading ? labels.describeReadingProblem(reading)
        : step && (step.lifecycle === 'failed' || step.lifecycle === 'cancelled') ? labels.describeUnmeasured(step) : undefined;
    const beforeProblem = beforeEstimate === null ? problem(readReadingProblem(run.baselineReadings.length ? run.baselineReadings : today?.readings ?? [], todayStep, primary, conditions), todayStep) : undefined;
    const { keptVersion, confirmation } = run;
    const keptConfirmation = keptVersion.status === 'kept' ? keptVersion.confirmationStatus : undefined;
    const confirmed = keptConfirmation ?? confirmation?.status ?? null;
    const checkedRevision = confirmation?.revision;
    const confirmationReadings = new Map<string, ExperimentReading[]>();
    for (const reading of confirmation?.readings ?? []) {
        const revision = reading.source.revision;
        if (revision === undefined) continue;
        const readings = confirmationReadings.get(revision);
        if (readings) readings.push(reading);
        else confirmationReadings.set(revision, [reading]);
    }
    const checks = checkedRevision !== undefined && confirmationReadings.get(checkedRevision)?.length === confirmation?.readings.length
        ? read(evaluationSchema, confirmation)?.comparison.candidates[0] : undefined;
    const checkedValue = toNumber(checks?.measurements?.find((entry) => entry.conditionId === primary?.id)?.candidate);
    const comparison = compared ? read(evaluationSchema, today?.evaluation) : undefined;
    const chosen = comparison?.keepVersion !== undefined;
    const keptAttempt = keptVersion.status === 'kept' ? findAddressedAttempt(run, keptVersion.revision, run.best) : undefined;
    const checkedAttempt = findAddressedAttempt(run, checkedRevision, confirmation?.chosen?.source.invocation);
    const leftOutRounds = new Set(run.attempts.flatMap((attempt) => {
        const leftOut = read(ruleSchema, attempt.rule)?.leftOut;
        if (leftOut) return [leftOut.round];
        return attempt.question?.result === 'leave_out' ? [roundOf(attempt)] : [];
    }));
    const stillRunning = !isTerminalAutomationRunStateV3(run.state) && run.state !== 'interrupted';
    const finishedTries = run.state === 'succeeded' && isEndedByPerson(run);
    const provisional = confirmed !== 'did_not_hold' && keptVersion.status === 'pending' && (stillRunning || finishedTries)
        ? compared ? run.attempts.find((attempt) => attempt.scope.index === comparison?.selectedIndex)
            : findLast(run.attempts, (attempt) => isRoundGain(attempt, read(evaluationSchema, attempt.evaluation))
                && !leftOutRounds.has(roundOf(attempt)))
        : undefined;
    const best = keptAttempt ?? provisional;
    const bestId = best ? readExperimentAttemptId(best) : null;
    const held = keptAttempt !== undefined && (keptConfirmation !== undefined || checkedAttempt === keptAttempt) && confirmed === 'held';

    const values = new Map<string, Readonly<{ values: readonly number[]; value: number | null }>>();
    const byRound = new Map(run.attempts.flatMap(attempt =>
        attempt.scope.roundIndex === undefined || isRoundGain(attempt, read(evaluationSchema, attempt.evaluation))
            ? [[roundOf(attempt), readExperimentAttemptId(attempt)] as const] : []));
    const tries: ExperimentTry[] = [];
    const open: ExperimentCurrentTry[] = [];
    const resumed = new Set<string>();
    let collectsIdeas = false;
    // Plain names of an older list say neither why nor of what kind: that experiment has no board.
    const ideas = run.visitors === undefined && run.ideas?.ideas.some((idea) => idea.group !== null) ? run.ideas : undefined;
    let asksAfterId: string | undefined;

    // Today is a reference unless it also has a kept decision or a new reading of its own.
    const attempts = compared ? run.attempts.filter((attempt) => attempt !== today
        || attempt === best || comparison?.comparison.baseline?.reason === 'measurement_changed'
        || comparison?.comparison.baseline?.reason === 'measurement_unverified'
        || (attempt.revision !== undefined && confirmationReadings.has(attempt.revision))) : run.attempts;
    let hadGain = false;
    // Nothing of a Run that is over still runs, also where its computer has yet to confirm the stop.
    const goesOn = !isTerminalAutomationRunStateV3(run.state) && (run.state !== 'interrupted' || labels.paused);
    const latestRound = attempts.at(-1)?.scope.roundIndex;
    for (const [position, attempt] of attempts.entries()) {
        // Looking for ideas is no try, also where it ended before the first one.
        if (attempt.collectsIdeas && ideas) { collectsIdeas = true; continue; }
        const id = readExperimentAttemptId(attempt);
        const order = position + 1;
        const admitted = read(ruleSchema, attempt.rule);
        const leftOut = leftOutRounds.has(roundOf(attempt));
        const build = read(buildSchema, attempt.build);
        const incumbent = admitted?.previous?.incumbent;
        const baseId = incumbent?.round === undefined ? null : byRound.get(incumbent.round) ?? null;
        const versionReadings = attempt.scope.roundIndex === undefined || attempt.revision === undefined
            ? attempt.readings : attempt.readings.filter(reading => reading.source.revision === attempt.revision);
        const measured = readValues(versionReadings, primary);
        const evaluation = read(evaluationSchema, attempt.evaluation);
        const candidate = readCandidate(evaluation, attempt, compared);
        const comparedMeasure = candidate?.measurements?.find((entry) => entry.conditionId === primary?.id);
        const value = toNumber(comparedMeasure?.candidate) ?? middle(measured);
        const evaluatedBase = toNumber(comparedMeasure?.baseline);
        if (baseId === null) evaluatedBefore ??= evaluatedBase;
        const base = baseId === null ? { values: beforeValues, value: evaluatedBefore ?? beforeEstimate } : values.get(baseId);
        const baseValue = evaluatedBase ?? base?.value ?? null;
        const baseValues = base?.values ?? [];
        const isChecked = checkedAttempt === attempt;
        const checkedConditions = isChecked ? checks?.absolute?.conditions : undefined;
        const again = attempt.revision === undefined || (checkedAttempt && checkedRevision === attempt.revision && !isChecked)
            ? [] : readValues(confirmationReadings.get(attempt.revision) ?? [], primary);
        const againValue = again.length > 0 ? (isChecked ? checkedValue : null) ?? middle(again) : null;
        const readings: ExperimentReadings[] = [
            ...(baseValue === null ? [] : [{ label: 'before' as const, value: baseValue, values: baseValues }]),
            ...(value === null ? [] : [{ label: 'with' as const, value, values: measured }]),
            ...(againValue === null ? [] : [{ label: 'again' as const, value: againValue, values: again }]),
        ];
        const name = readAttemptName(attempt, compared, build?.idea) ?? (compared ? labels.versionName(order, attempt.revision) : labels.tryName(order));
        const fullRevision = ScmCommitOidSchema.safeParse(attempt.revision).data;
        const reviewComparison = fullRevision === undefined ? undefined : ScmRevisionRangeV1Schema.safeParse({
            kind: 'revisionRange', baseOid: admitted?.baseRevision ?? todayRevision, headOid: fullRevision,
        }).data;
        const builder = readWorkflowItemWorkerRef((attempt.refinement ?? attempt.build)?.execution);
        const shared = { id, order, name, baseId, readings, begunDifferently: admitted?.differentBeginning === true,
            ...(build ? { change: build.change } : {}),
            ...(fullRevision ? { fullRevision } : {}), ...(reviewComparison ? { reviewComparison } : {}), ...(attempt.pictures ? { pictures: attempt.pictures } : {}), ...(builder ? { builder } : {}),
        };
        // Its result is known before the question about it is asked, and stays so while the next try gets ready.
        const asked = attempt.question?.lifecycle === 'waiting_for_review' || attempt.question?.lifecycle === 'completed';
        if (attempt.question?.lifecycle === 'waiting_for_review') asksAfterId = id;
        // A version that has its number is open until its whole round is judged.
        const unjudged = attempt.state === 'completed' && attempt.scope.roundIndex !== undefined && attempt.scope.roundIndex === latestRound && !isOver(attempt.evaluation);
        if (goesOn && !asked && (attempt.state === 'queued' || attempt.state === 'running' || attempt.state === 'waiting' || unjudged)) {
            if (labels.resumedInvocationIds && isResumed(attempt, labels.resumedInvocationIds)) resumed.add(id);
            if (attempt.collectsIdeas) collectsIdeas = true;
            else open.push({ ...shared, stage: readStage(attempt, measured.length, admitted?.repeats), readingsDone: measured.length, readingsTotal: Math.max(admitted?.repeats ?? 1, measured.length) });
            continue;
        }
        const gain = isRoundGain(attempt, evaluation);
        hadGain ||= gain;
        const kept = best === attempt;
        const attemptConfirmation = attempt === keptAttempt && keptConfirmation !== undefined ? keptConfirmation
            : isChecked ? confirmation?.status : undefined;
        const didNotHold = attemptConfirmation === 'did_not_hold';
        const unanswered = attemptConfirmation === 'not_known' && keptVersion.status !== 'pending';
        // What is kept is told by its second, independent measurement. Today stays the start that the others are told against.
        const told = kept ? isChecked && attempt !== today && (confirmed === 'held' || didNotHold) : unanswered || didNotHold;
        const outcome = leftOut ? 'left_out'
            : didNotHold || (!kept && unanswered) ? 'not_confirmed'
            : kept && unanswered ? 'unresolved'
            : readOutcome(candidate, kept || (!compared && gain), value, baseValue, compared || attempt.scope.roundIndex !== undefined);
        const improved = compared || attempt.scope.roundIndex !== undefined && !gain ? !didNotHold && !unanswered && candidate?.comparison === 'better' : gain;
        const conditionStatus = (id: string) => {
            const fresh = checkedConditions?.find((entry) => entry.conditionId === id && entry.status !== 'not_known');
            return fresh ? { ...fresh, cases: undefined } : attempt.conditions.find((entry) => entry.id === id)?.result;
        };
        const mustStay = conditions.filter((condition) => condition.mustStay).map((condition): ExperimentMustStay => {
            const verdict = conditionStatus(condition.id);
            const cases = verdict && 'cases' in verdict ? verdict.cases?.filter((entry) => entry.status === 'not_met').map((entry) => entry.caseId) : undefined;
            const detail = verdict?.detail ?? cases?.join(', ');
            return { id: condition.id, name: condition.name, state: verdict?.status === 'met' ? 'held' : verdict?.status === 'not_met' ? 'broke' : 'unknown', ...(detail ? { detail } : {}) };
        });
        const firstBroke = mustStay.find((entry) => entry.state === 'broke');
        const firstUnknown = mustStay.find((entry) => entry.state === 'unknown');
        const unmet = (didNotHold || attempt === keptAttempt || compared)
            // The best one is not broken by being short of the aim: its number says that.
            ? conditions.find((condition) => (condition.id !== primary?.id || !(kept && !compared) || didNotHold) && conditionStatus(condition.id)?.status === 'not_met') : undefined;
        // The number that counts breaks nothing by falling short: it isn't there yet. Where it didn't hold, its two numbers say so.
        const missed = unmet !== undefined && unmet.id === primary?.id && !unmet.mustStay ? toNumber(primary.target) : null;
        const cost = labels.describeUsage(attempt);
        const cutOff = !goesOn && isCutOff(attempt);
        const readingProblem = measured.length ? undefined : readReadingProblem(attempt.readings, attempt.measurement, primary, conditions);
        const measurementRefusal = candidate?.reason === 'measurement_changed' ? labels.measurementChanged
            : candidate?.reason === 'measurement_unverified' ? labels.measurementUnverified : undefined;
        const reason = measurementRefusal ? measurementRefusal.reason
            : outcome === 'unmeasured' ? (cutOff && !readingProblem && attempt.measurement?.lifecycle !== 'failed' ? labels.endedUnmeasured : undefined) ?? problem(readingProblem, attempt.measurement) ?? labels.describeUnmeasured(attempt)
            ?? (beforeProblem && measured.length ? labels.nothingToCompare : undefined)
            : outcome === 'broke' && firstBroke ? labels.brokeName(firstBroke.name)
                : unanswered ? labels.unanswered
                : outcome === 'unresolved' ? (candidate ? undefined : cutOff || !goesOn && !isOver(attempt.evaluation) && attempt.state === 'completed' ? labels.endedUnjudged : labels.describeUnmeasured(attempt)) ?? (firstUnknown ? labels.unresolvedName(firstUnknown.name) : undefined)
                : unmet ? missed !== null ? didNotHold ? undefined : labels.notGoodEnough(measure.formatTarget(missed)) : labels.brokeName(unmet.name) : undefined;
        values.set(id, { values: measured, value });
        tries.push({
            ...shared, value: outcome === 'unmeasured' ? null : told ? againValue ?? value : value, outcome,
            ...(build ? { lesson: build.lesson } : {}), ...(mustStay.length ? { mustStay } : {}), ...(improved ? { improved } : {}),
            ...(attempt.revision ? { revision: attempt.revision.slice(0, 7) } : {}), ...(cost ? { cost } : {}), ...(reason ? { reason } : {}), ...(measurementRefusal ? { verdict: measurementRefusal.verdict } : {}),
        });
    }

    const named = new Set([...tries, ...open].map((item) => ideaKey(item.name)));
    // By their kind, as they stood before.
    const kinds = [...new Set(ideas?.ideas.map((idea) => idea.group))];
    const untried = (collectsIdeas ? ideas?.ideas : ideas?.remaining)?.filter((idea) => !named.has(ideaKey(idea.name)))
        .sort((left, right) => kinds.indexOf(left.group) - kinds.indexOf(right.group)).map((idea) => idea.name) ?? [];
    const followed = FOLLOWED.flatMap((stage) => open.filter((item) => item.stage === stage));
    const current = followed.find((item) => resumed.has(item.id)) ?? followed[0] ?? null;
    const beside = open.filter((item) => item !== current);
    // One that needs the person is what it is about, whatever the others do.
    const unmade = latestRound === undefined || current?.stage === 'needs_you' ? [] : open.filter((item) => item.stage === 'making' || item.stage === 'queued');
    const waitsFor = unmade.length < attempts.filter((attempt) => attempt.scope.roundIndex === latestRound).length ? unmade : [];

    // The evaluator asked the first measurement whether it is good enough; the number that counts has to be, too.
    const reached = held && (compared || (read(evaluationSchema, keptAttempt.evaluation)?.goodEnough === true && isGoodEnough(tries.find((item) => item.id === bestId)?.value ?? null, primary)));
    const over = readEnd(run, reached, held, bestId !== null || hadGain || confirmed !== null, labels.paused);
    const beforeValue = evaluatedBefore ?? beforeEstimate;
    // Without that measurement there is nothing to compare with, and the round ends before its first try.
    const unretained = retained !== undefined && retainedValues.length === 0 && beforeProblem === undefined && over !== null && run.attempts.length === 0;
    const end = unretained && over !== 'stopped' ? 'failed' : over;
    const retainedReason = unretained ? problem(readReadingProblem(retained.readings, retained.step, primary, conditions), retained.step) : undefined;
    const moved = retained === undefined || (!unretained && (retainedValues.length === 0 || (run.attempts.length === 0 && end === null))) ? undefined
        : { value: unretained ? null : beforeValue, ...(retainedReason ? { reason: retainedReason } : {}),
            ...(retained.confirmationStatus === undefined ? {} : { confirmationStatus: retained.confirmationStatus }),
            sameAsToday: !unretained && retained.readings[0]?.source.revision === run.baselineReadings[0]?.source.revision };
    const endReason = end === 'failed' && run.endReason && 'code' in run.endReason ? labels.describeUnmeasured({ reason: run.endReason }, run.endBlockId) : undefined;
    const asked = [run.rule, ...run.attempts.map((attempt) => attempt.rule)].find((step) => objectiveSchema.safeParse(step?.input).success)?.input;
    const objective = objectiveSchema.safeParse(asked).data?.objective;
    const started = startedSchema.safeParse(asked).data;
    const targetAtStart = toNumber(started && findMainCondition(started.goodEnough, started.conditions)?.target);
    return {
        title: objective === undefined ? labels.title : renameExperimentTarget(objective, measure, targetAtStart, measure.target), measure, before: { value: beforeValue, readings: beforeValues, ...(beforeProblem ? { problem: beforeProblem } : {}) }, tries, current, ...(beside.length ? { beside } : {}), ...(waitsFor.length ? { waitsFor } : {}), ...(collectsIdeas ? { collectsIdeas } : {}), ...(ideas ? { ideas: { unfinished: ideas.unfinished, untried, found: ideas.ideas.map((idea) => ({ ...idea, goesFirst: idea.goesFirst && !ideas.unfinished })) } } : {}), bestId,
        ...(moved ? { moved } : {}), ...(compared ? { compared } : {}), ...(chosen ? { chosen } : {}), maxTries: labels.maxTries, reached, paused: labels.paused, ...(labels.resuming ? { resuming: true as const } : {}), end, ...(endReason ? { endReason } : {}), confirmed,
        ...(end === null && asksAfterId ? { asksAfterId } : {}),
        ...(end === null && run.endReason !== undefined ? { triesOver: true } : {}),
        ...(run.confirmation?.measurementSource === 'independent' ? { confirmedByOwnCheck: true } : {}),
        ...(labels.spending ? { spending: labels.spending } : {}),
    };
}
