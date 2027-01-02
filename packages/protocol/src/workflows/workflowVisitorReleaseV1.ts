import { z } from '../zodRuntimePolicy.js';
import { WorkflowGoalConditionWithoutSourceV1Schema } from './workflowGoalConditionsV1.js';
import { atWorkflowDecimalPrecision, compareWorkflowDecimal, parseWorkflowMeasurementDecimal } from './workflowDecimalV1.js';

import type { PullRequestDeploymentEvidenceV1 } from '../actions/executor/taskLinkedEvidence.js';
import {
    DeploymentVersionListResultV1Schema,
    DeploymentVersionValueV1Schema,
    DeploymentVersionStartResultV1Schema,
    deploymentVersionTestScopeFieldsV1,
    deploymentVersionTestScopeIsValidV1,
    DeploymentVersionStopInputV1Schema,
    resolveDeploymentVersionTestRuleV1,
    DeploymentVersionWriteResultV1Schema,
} from '../deployments/deploymentVersionsV1.js';
import { AnalyticsVersionComparisonMeasureV1Schema, AnalyticsVersionComparisonCaseV1Schema } from '../deployments/telemetryAnalyticsV1.js';
import { asProtocolZod } from '../plugins/actions/internalProtocolZodAdapter.js';
import { StrictJsonValueSchema } from '../json/strictJsonValue.js';
import { readVersionedArtifactReportV1 } from '../sessions/relations/workerUpdateV1.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { ScmCommitOidSchema } from '../scm/commitPublication.js';
import {
    planWorkflowVisitorDurationV1,
    planWorkflowVisitorTimingV1,
    prepareWorkflowVisitorStartV1,
    prepareWorkflowVisitorVersionSaveV1,
    projectWorkflowVisitorRoundV1,
    projectWorkflowVisitorTriesV1,
    prepareWorkflowVisitorQuestionV1,
    readWorkflowVisitorRoundV1,
    type WorkflowVisitorIdeaV1,
} from './workflowVisitorRoundsV1.js';

const name = z.string().check(z.minLength(1));
export const WorkflowVisitorAddressInputV1Schema = z.strictObject({
    kind: z.literal('visitors'), serverId: name, environmentId: name, key: name, ruleId: z.optional(name),
    ...deploymentVersionTestScopeFieldsV1,
}).check(z.refine(deploymentVersionTestScopeIsValidV1, 'Choose one visitor audience'));
const address = WorkflowVisitorAddressInputV1Schema;
const timing = z.strictObject({ roundDays: z.number(), readingAfterDays: z.number(), endsAtMs: z.nullable(z.number()), durationMs: z.nullish(z.number()) });
const share = z.number().check(z.gt(0), z.lte(100));
const version = z.strictObject({ id: name, branch: name, share });
const picture = z.strictObject({ uri: name });
const checked = z.strictObject({ versionId: name, available: z.boolean(), picture: z.optional(picture) });
const idea = z.strictObject({ versionId: name, name: z.optional(name), picture: z.optional(picture), fate: z.optional(z.enum(['shown', 'lost', 'broken'])) });
const winner = z.enum(['person', 'results']);
const nextRound = z.enum(['ask', 'continue']);
const measure = asProtocolZod(AnalyticsVersionComparisonMeasureV1Schema);
export const WorkflowVisitorComparisonV1Schema = z.strictObject({
    goal: measure, furtherGoals: z.array(measure),
    limits: z.array(z.strictObject({ measure, name, permittedWorsening: z.number().check(z.nonnegative()) })),
});
export const WorkflowVisitorTimingV1Schema = timing;
export const WorkflowVisitorSharesV1Schema = z.array(share).check(z.minLength(2), z.refine(
    shares => Math.abs(shares.reduce((total, percent) => total + percent, 0) - 100) < 1e-9,
));
const started = DeploymentVersionStartResultV1Schema;
const COUNTED_CLOSE_RETRY_MS = 30_000;

const decision = z.strictObject({ choice: z.enum(['go_back', 'keep', 'keep_and_show', 'not_now', 'show']),
    versionId: z.optional(name) });
const eligibleVersions = z.array(name);

function revisionAddress({ serverId, environmentId, key }: Pick<z.infer<typeof address>, 'serverId' | 'environmentId' | 'key'>) {
    return { serverId, environmentId, key };
}

function getExactListedVersion(input: { address: z.infer<typeof address>; list: z.infer<typeof DeploymentVersionListResultV1Schema> }) {
    return input.list.items.find(row => row.environmentId === input.address.environmentId
        && (!row.mayChange || row.key === input.address.key));
}

const confirmedVisitorPreviews = z.object({ versions: z.array(version), ideas: z.array(idea) });

/** The choice names and exact draft published by the preceding steps of this round. */
export function readWorkflowVisitorVersionChoicesV1(
    input: Pick<import('../deployments/deploymentVersionsV1.js').DeploymentVersionSaveActionInputV1,
        'serverId' | 'environmentId' | 'key' | 'expectedRevision'>,
    listed: unknown,
    checked: unknown,
) {
    const list = DeploymentVersionListResultV1Schema.safeParse(listed);
    const previews = confirmedVisitorPreviews.safeParse(checked);
    if (!list.success || !previews.success) return null;
    const row = getExactListedVersion({ address: { kind: 'visitors', ...input }, list: list.data });
    if (!row?.mayChange || row.revision !== input.expectedRevision || !row.content) return null;
    const confirmedIds = new Set(previews.data.versions.map(({ id }) => id));
    const choices = previews.data.ideas.flatMap(({ versionId, name }) =>
        name && confirmedIds.has(versionId) ? [{ id: versionId, name, sentence: null }] : []);
    return choices.length > 0 ? { content: row.content, choices } : null;
}

function getExactSplit(input: { address: z.infer<typeof address>; started: z.infer<typeof started> }) {
    const { testId, round, allocationRevision } = input.started;
    return { ...revisionAddress(input.address), testId, round, allocationRevision };
}


export const WorkflowVisitorPlanInputV1Schema = lazyZodSchema(() => z.strictObject({
    phase: z.literal('visitor_plan'), address, round: z.number().check(z.int(), z.positive()),
    shares: WorkflowVisitorSharesV1Schema,
    maxRounds: z.number().check(z.int(), z.positive()),
    timing,
    list: DeploymentVersionListResultV1Schema,
    previous: z.optional(started),
    reading: z.optional(z.object({
        state: name, revision: z.optional(z.number()), autoKeptVersionId: z.optional(name),
        goalMet: z.optional(z.boolean()), limitReached: z.optional(z.boolean()),
    })),
}));
export const WorkflowVisitorPreviewsInputV1Schema = lazyZodSchema(() => z.strictObject({
    phase: z.literal('visitor_previews'), planned: z.array(version), baselineShare: share, previews: z.array(checked), fallback: z.boolean(),
    made: z.optional(z.array(z.object({ versionId: name, name: z.optional(name) }))),
    priorIdeas: z.optional(z.array(idea)),
}));
export const WorkflowVisitorReleaseInputV1Schema = lazyZodSchema(() => z.strictObject({
    phase: z.literal('visitor_release'), address, sessionId: name, pullRequestUrl: name, projectSourceId: name,
    checkedCommit: ScmCommitOidSchema,
}));
export const WorkflowVisitorSaveInputV1Schema = lazyZodSchema(() => z.strictObject({
    phase: z.literal('visitor_save'), address, list: DeploymentVersionListResultV1Schema, versions: z.array(version),
    previous: z.optional(started),
    expectedRevision: z.optional(z.number()),
}));
export const WorkflowVisitorStartInputV1Schema = lazyZodSchema(() => z.strictObject({
    phase: z.literal('visitor_start'), address, timing, winner, comparison: WorkflowVisitorComparisonV1Schema,
    saved: DeploymentVersionWriteResultV1Schema, ruleId: name, baselineVersionId: name,
    versions: z.array(version), shares: z.array(share),
    maxRounds: z.optional(z.number().check(z.int(), z.positive())), previous: z.optional(started),
}));
const visitorSplit = z.object({ serverId: name, environmentId: name, key: name, testId: name, round: z.number(), allocationRevision: z.number() });
const visitorView = lazyZodSchema(() => z.object({
    stage: z.enum(['visitors', 'reading']), round: z.number(),
    split: visitorSplit,
    bestVersionId: z.optional(name), shown: z.array(name), shares: z.array(z.number()),
    versions: z.array(z.object({ id: name, name, value: DeploymentVersionValueV1Schema, picture: z.optional(picture) })),
    enrollmentStartsAtMs: z.number(), newVisitorsUntilMs: z.number(), resultOnMs: z.number(),
    ideas: z.array(idea),
}));
const visitorResult = lazyZodSchema(() => z.object({
    versionId: name, value: z.optional(z.number()), baseValue: z.optional(z.number()),
    assigned: z.number(), baseAssigned: z.optional(z.number()), confirmed: z.null(),
    range: z.optional(z.nullable(z.tuple([z.number(), z.number()]))),
    limits: z.array(z.object({ id: name, name, judgment: z.enum(['within', 'worse', 'uncertain']), n: z.optional(z.number()) })),
    outcome: z.optional(z.enum(['kept', 'broke', 'worse', 'too_close', 'too_few', 'better_not_best'])),
}));
const visitorReading = lazyZodSchema(() => z.object({
    state: name, split: z.optional(z.object({ round: z.number() })), tries: z.optional(z.array(visitorResult)),
    readingRefusal: z.optional(name),
    readingCase: z.optional(asProtocolZod(AnalyticsVersionComparisonCaseV1Schema)),
    favouredVersionId: z.optional(name),
}));
const visitorPreviews = z.object({ ideas: z.array(idea), reason: z.optional(z.enum(['fallback_unverified', 'no_checked_versions'])) });
const visitorQuestion = z.object({
    asks: z.array(z.enum(['winner', 'next_round'])), favouredVersionId: z.optional(name),
    nextVersionIds: z.array(name), nextResultOnMs: z.optional(z.number()), answerUntilMs: z.number(),
    choices: z.array(z.object({ id: name, label: name })),
});
const visitorKeep = z.object({ by: winner, versionId: name, state: z.enum(['confirmed', 'refused']) });
export const WorkflowVisitorViewInputV1Schema = lazyZodSchema(() => z.strictObject({
    phase: z.literal('visitor_view'), address, list: DeploymentVersionListResultV1Schema,
    started,
    ideas: z.array(idea),
    baselinePreviews: z.optional(z.array(checked)),
}));

export const WorkflowVisitorReadInputV1Schema = lazyZodSchema(() => z.strictObject({
    phase: z.literal('visitor_read'), address, list: DeploymentVersionListResultV1Schema, started,
    baselineVersionId: name, endsAtMs: z.number(), comparison: WorkflowVisitorComparisonV1Schema,
    goodEnough: z.optional(z.nullable(WorkflowGoalConditionWithoutSourceV1Schema)),
}));
export const WorkflowVisitorQuestionInputV1Schema = lazyZodSchema(() => z.strictObject({
    phase: z.literal('visitor_question'), address, winner, nextRound, endsAtMs: z.number(),
    versions: z.array(version), baselineVersionId: name, favouredVersionId: z.optional(name), autoKeptVersionId: z.optional(name),
    nextVersions: z.optional(z.array(version)), nextResultOnMs: z.optional(z.number()),
    revision: z.optional(z.number()),
}));
export const WorkflowVisitorDecisionInputV1Schema = lazyZodSchema(() => z.strictObject({
    phase: z.literal('visitor_decision'), address,
    question: z.strictObject({ askWinner: z.boolean(), askNext: z.boolean(), eligibleVersions }),
    revision: z.optional(z.number()), split: z.optional(visitorSplit), answer: z.optional(name), explicitAnswer: z.optional(decision),
}));
const visitorDecisionResult = z.object({
    show: z.boolean(),
    keep: z.optional(z.object({ expectedRevision: z.number(), versionId: name })),
    stop: z.optional(DeploymentVersionStopInputV1Schema),
});

export const WorkflowVisitorPermissionInputV1Schema = lazyZodSchema(() => z.strictObject({
    phase: z.literal('visitor_permission'), address, nextRound, endsAtMs: z.number(),
    planned: z.boolean(), checked: z.optional(z.boolean()), askWinner: z.boolean(), askNext: z.boolean(),
    revision: z.number(), keep: z.optional(DeploymentVersionWriteResultV1Schema), decision: z.optional(visitorDecisionResult),
}));

const versionReports = lazyZodSchema(() => z.array(z.strictObject({ versionId: name, report: StrictJsonValueSchema })));

/** What one round recorded: the row `visitor_record` leaves behind, which `visitor_finish` and a page read back. */
export const WorkflowVisitorRoundRecordV1Schema = lazyZodSchema(() => z.object({
    round: z.number(), keep: z.nullable(visitorKeep), endsAtMs: z.optional(z.number()), startRefusal: z.optional(name), reports: z.optional(versionReports),
    restore: z.optional(z.strictObject({ state: z.enum(['confirmed', 'unconfirmed']) })),
    release: z.optional(StrictJsonValueSchema), reading: z.optional(visitorReading),
    view: z.optional(z.union([visitorView, z.object({ ok: z.literal(false) })])),
    previews: z.optional(visitorPreviews), question: z.optional(z.nullable(visitorQuestion)),
}));
export const WorkflowVisitorFinishInputV1Schema = lazyZodSchema(() => z.strictObject({
    phase: z.literal('visitor_finish'), address, endsAtMs: z.nullable(z.number()),
    rounds: z.optional(z.array(z.object({
        'visitor-round': z.optional(z.object({ 'visitor-record': z.optional(WorkflowVisitorRoundRecordV1Schema) })),
    }))),
}));
export const WorkflowVisitorRecordInputV1Schema = lazyZodSchema(() => z.strictObject({
    phase: z.literal('visitor_record'), address, planned: z.optional(z.array(version)), reports: z.optional(versionReports),
    startRefusal: z.optional(name), keepRequested: z.optional(name), endsAtMs: z.optional(z.number()),
    stopRequested: z.optional(z.number()), restored: z.optional(DeploymentVersionWriteResultV1Schema),
    release: z.optional(StrictJsonValueSchema), reading: z.optional(visitorReading),
    view: z.optional(z.union([visitorView, z.object({ ok: z.literal(false) })])),
    previews: z.optional(visitorPreviews), question: z.optional(z.nullable(visitorQuestion)),
    round: z.number(),
    keep: z.optional(DeploymentVersionWriteResultV1Schema),
    autoKeptVersionId: z.optional(name),
}));

export type VisitorPhase =
    | z.infer<typeof WorkflowVisitorPlanInputV1Schema>
    | z.infer<typeof WorkflowVisitorPreviewsInputV1Schema>
    | z.infer<typeof WorkflowVisitorReleaseInputV1Schema>
    | z.infer<typeof WorkflowVisitorSaveInputV1Schema>
    | z.infer<typeof WorkflowVisitorStartInputV1Schema>
    | z.infer<typeof WorkflowVisitorViewInputV1Schema>
    | z.infer<typeof WorkflowVisitorReadInputV1Schema>
    | z.infer<typeof WorkflowVisitorQuestionInputV1Schema>
    | z.infer<typeof WorkflowVisitorDecisionInputV1Schema>
    | z.infer<typeof WorkflowVisitorPermissionInputV1Schema>
    | z.infer<typeof WorkflowVisitorRecordInputV1Schema>
    | z.infer<typeof WorkflowVisitorFinishInputV1Schema>;

type ReadRelease = (input: {
    serverId: string; environmentId: string; projectSourceId: string; sessionId: string; prRef: { url: string };
}) => Promise<PullRequestDeploymentEvidenceV1>;

/** The measure of the site that says whether a visitors' experiment is good enough: the same one in the same unit, or none. */
export function findWorkflowVisitorGoalMeasureV1<M extends Readonly<{ id: string; unit: string }>>(
    condition: z.infer<typeof WorkflowGoalConditionWithoutSourceV1Schema> | null | undefined, measures: readonly M[],
): M | undefined {
    if (condition?.kind !== 'measure' || condition.proof !== 'self' || condition.caseIds) return undefined;
    return measures.find(measure => measure.id === condition.measure && measure.unit === condition.unit);
}

function visitorGoalMet(
    condition: z.infer<typeof WorkflowGoalConditionWithoutSourceV1Schema> | null | undefined,
    reading: Extract<ReturnType<typeof readWorkflowVisitorRoundV1>, { state: 'settled' }>['reading'],
    baselineVersionId: string,
) {
    const goal = findWorkflowVisitorGoalMeasureV1(condition, reading.result.goals);
    if (condition?.kind !== 'measure' || !goal) return;
    const value = goal.versions.find(version => version.version === (reading.result.keepVersion ?? baselineVersionId))?.value;
    if (value == null) return;
    const operands = [String(value), condition.target].map(text =>
        atWorkflowDecimalPrecision(parseWorkflowMeasurementDecimal(text), condition.precision));
    const order = compareWorkflowDecimal(operands[0]!, operands[1]!);
    return { lt: order < 0, lte: order <= 0, eq: order === 0, gte: order >= 0, gt: order > 0 }[condition.comparator];
}

export type WorkflowVisitorRoundRecordV1 = z.infer<typeof WorkflowVisitorRoundRecordV1Schema>;

/** Every round read together, also while the last one is still open. */
export function recordWorkflowVisitorRoundsV1(rows: readonly WorkflowVisitorRoundRecordV1[]) {
    const versions = new Map<string, z.infer<typeof visitorView>['versions'][number]>();
    const names = new Map<string, string>();
    const roundViews = new Map<number, z.infer<typeof visitorView> | { round: number; ideas: z.infer<typeof idea>[] }>();
    const readings = new Map<number, z.infer<typeof visitorReading>>();
    let keep: WorkflowVisitorRoundRecordV1['keep'] = null;
    let restore: WorkflowVisitorRoundRecordV1['restore'];
    let question: WorkflowVisitorRoundRecordV1['question'];
    let release: WorkflowVisitorRoundRecordV1['release'];
    let readingProblem: string | undefined;
    let startRefusal: string | undefined;
    let stage: 'visitors' | 'reading' | undefined;
    for (const row of rows) {
        const view = row.view && 'split' in row.view ? row.view : undefined;
        const ideas = view?.ideas ?? row.previews?.ideas;
        if (ideas) {
            for (const { versionId, name: madeName, picture } of ideas) {
                if (madeName !== undefined) names.set(versionId, madeName);
                versions.set(versionId, { id: versionId, name: madeName ?? versionId, value: { kind: 'branch', name: versionId },
                    ...(picture ? { picture } : {}) });
            }
            // The Workflow's iteration orders the page. Home's allocation number can start higher.
            roundViews.set(row.round, view ? { ...view, round: row.round } : { round: row.round, ideas });
        }
        // A later round shows the kept version again without having made it.
        for (const version of view?.versions ?? []) versions.set(version.id, { ...versions.get(version.id), ...version, name: names.get(version.id) ?? version.name });
        if (row.reading) {
            stage = 'reading';
            readingProblem = row.reading.readingRefusal;
            // The starter reads the preceding iteration's live allocation before making this iteration's previews.
            if (row.reading.split && row.reading.tries) readings.set(row.round - 1, row.reading);
        }
        if (view && (!row.reading || (row.reading.split?.round ?? view.round) < view.round)) {
            stage = view.stage;
            readingProblem = undefined;
        }
        startRefusal = row.startRefusal ?? row.previews?.reason ?? startRefusal;
        if (row.keep) keep = row.keep;
        if (row.restore) restore = row.restore;
        if (row.question !== undefined) question = row.question;
        if (row.release !== undefined) release = row.release;
    }
    const rounds = [...roundViews.values()].map(view => {
        const { versions: _versions, stage: _stage, ...round } = 'split' in view
            ? view : { ...view, versions: undefined, stage: undefined };
        const reading = readings.get(round.round);
        return {
            ...round,
            ...(reading?.tries === undefined ? {} : { results: reading.tries }),
            ...(reading?.readingCase === undefined ? {} : { readingCase: reading.readingCase }),
            ...(reading?.favouredVersionId === undefined ? {} : { favouredVersionId: reading.favouredVersionId }),
        };
    });
    const keptVersionId = keep?.state === 'confirmed' ? keep.versionId : undefined;
    const report = keptVersionId === undefined ? undefined : readVersionedArtifactReportV1(
        rows.flatMap(row => row.reports ?? []).find(row => row.versionId === keptVersionId)?.report);
    return { versions: [...versions.values()], rounds,
        ...(report ? { report } : {}),
        ...(stage ? { stage } : {}), ...(keep ? { keep } : {}),
        ...(release === undefined ? {} : { release }),
        ...(restore === undefined ? {} : { restore }),
        ...(readingProblem === undefined ? {} : { readingProblem }),
        ...(question ? { question } : {}),
        ...(startRefusal === undefined ? {} : { startRefusal }) };
}

const refuse = <T extends string>(reason: T) => ({ ok: false as const, reason });

export async function executeWorkflowVisitorPhaseV1(
    input: VisitorPhase,
    context: { nowMs: number; runId: string; readRelease?: ReadRelease },
) {
    switch (input.phase) {
        case 'visitor_plan': {
            if (input.round > input.maxRounds) return refuse('round_limit');
            if (input.previous) {
                if (input.reading?.state !== 'settled' || input.reading.revision === undefined) return refuse('reading_unavailable');
                if (input.reading.limitReached) return refuse('limit');
                if (input.reading.goalMet) return refuse('good_enough');
            }
            const endsAtMs = input.previous?.endsAtMs ?? input.timing.endsAtMs;
            const plan = endsAtMs === null ? { ok: true as const }
                : planWorkflowVisitorTimingV1({ ...input.timing, endsAtMs }, context.nowMs);
            if (!plan.ok) return plan;
            const row = getExactListedVersion(input);
            if (!row) return refuse('no_environment');
            if (!row.mayChange) return refuse('may_not_publish');
            const serving = row.serving;
            if (!serving) return refuse('no_environment');
            const test = serving.test;
            if (input.round === 1 && (test?.state === 'running'
                || (test?.state === 'finished' && test.endsAtMs !== undefined && test.endsAtMs > context.nowMs && !test.keptVersionId))) {
                return refuse('test_already_running');
            }
            if (input.previous && (row.revision !== input.reading?.revision || test?.id !== input.previous.testId
                || test.round !== input.previous.round || test.allocationRevision !== input.previous.allocationRevision)) {
                return refuse('allocation_changed');
            }
            const rule = resolveDeploymentVersionTestRuleV1(serving, input.address.ruleId);
            if (!rule) return refuse('no_rule');
            return {
                ...plan,
                baselineVersionId: rule.baselineVersionId,
                existingVersionIds: serving.versions.map(version => version.id),
                versions: input.shares.slice(1).map((percent, index) => {
                    const id = `${context.runId}-${input.round}-${index + 1}`;
                    return { id, branch: id, share: percent };
                }),
            };
        }
        case 'visitor_previews': {
            const byId = new Map(input.previews.map(preview => [preview.versionId, preview]));
            const versions = input.planned.filter(candidate => byId.get(candidate.id)?.available === true);
            const ideas = new Map((input.priorIdeas ?? []).map(row => [row.versionId, row]));
            const names = new Map((input.made ?? []).map(row => [row.versionId, row.name]));
            for (const candidate of input.planned) {
                const preview = byId.get(candidate.id);
                const madeName = names.get(candidate.id);
                const row: WorkflowVisitorIdeaV1 = { ...ideas.get(candidate.id), versionId: candidate.id,
                    ...(madeName === undefined ? {} : { name: madeName }),
                    ...(preview?.picture ? { picture: preview.picture } : {}),
                    ...(preview?.available ? {} : { fate: 'broken' as const }) };
                ideas.set(candidate.id, row);
            }
            const baseline = input.baselineShare + input.planned.reduce((sum, candidate) =>
                sum + (byId.get(candidate.id)?.available ? 0 : candidate.share), 0);
            return { ok: input.fallback && versions.length > 0, versions,
                ...(input.fallback && versions.length ? { checkedVersions: versions } : {}),
                shares: [baseline, ...versions.map(candidate => candidate.share)], ideas: [...ideas.values()],
                ...(!input.fallback ? { reason: 'fallback_unverified' as const }
                    : versions.length ? {} : { reason: 'no_checked_versions' as const }) };
        }
        case 'visitor_release': {
            if (!context.readRelease) return refuse('release_unavailable');
            const { serverId, environmentId } = input.address;
            const evidence = await context.readRelease({
                serverId, environmentId, sessionId: input.sessionId, projectSourceId: input.projectSourceId,
                prRef: { url: input.pullRequestUrl },
            });
            if (!('kind' in evidence) || evidence.kind !== 'deployed') return { ok: false as const, evidence };
            if (evidence.comparedCommitKind === 'head' && evidence.comparedCommitSha !== input.checkedCommit) {
                return { ok: false as const, reason: 'checked_commit_changed' as const, evidence };
            }
            return { ok: true as const, evidence };
        }
        case 'visitor_save': {
            const row = getExactListedVersion(input);
            if (!row) return refuse('no_environment');
            if (!row.mayChange) return refuse('may_not_publish');
            const test = row.serving?.test;
            if (input.previous && (input.expectedRevision !== row.revision || test?.id !== input.previous.testId
                || test.round !== input.previous.round || test.allocationRevision !== input.previous.allocationRevision)) {
                return refuse('allocation_changed');
            }
            if (!input.previous && (test?.state === 'running' || (test?.state === 'finished'
                && test.endsAtMs !== undefined && test.endsAtMs > context.nowMs && !test.keptVersionId))) {
                return refuse('test_already_running');
            }
            return prepareWorkflowVisitorVersionSaveV1(input.address, row, input.versions);
        }
        case 'visitor_start': {
            const endsAtMs = input.previous?.endsAtMs ?? input.timing.endsAtMs;
            let roundTiming;
            if (endsAtMs === null) {
                roundTiming = planWorkflowVisitorDurationV1(input.timing);
            } else {
                roundTiming = planWorkflowVisitorTimingV1({ ...input.timing, endsAtMs }, context.nowMs);
            }
            if (!roundTiming.ok) return roundTiming;
            const { comparison } = input;
            const result = prepareWorkflowVisitorStartV1({ ...input, timing: roundTiming,
                comparison: { ...comparison, limits: comparison.limits.map(({ measure, permittedWorsening }) =>
                    ({ measure, permittedWorsening })) },
                versions: input.versions.map(candidate => candidate.id) });
            return result.ok && 'resultOnMs' in roundTiming ? { ...result, readingAt: new Date(roundTiming.resultOnMs).toISOString(),
                answerUntil: new Date(roundTiming.endsAtMs).toISOString() } : result;
        }
        case 'visitor_view': {
            const row = getExactListedVersion(input);
            if (!row?.mayChange) return refuse('allocation_unavailable');
            const view = projectWorkflowVisitorRoundV1(getExactSplit(input), row, input.ideas, context.nowMs);
            if (!view) return refuse('allocation_unavailable');
            const picture = input.baselinePreviews?.find(preview => preview.available && preview.versionId === view.bestVersionId)?.picture;
            return picture === undefined ? view : {
                ...view,
                versions: view.versions.map(version => version.id === view.bestVersionId ? { ...version, picture } : version),
            };
        }
        case 'visitor_read': {
            const row = getExactListedVersion(input);
            if (!row?.mayChange) return { state: 'unavailable' as const };
            const split = getExactSplit(input);
            const reading = readWorkflowVisitorRoundV1(split, row);
            if (reading.state === 'pending' && context.nowMs < input.endsAtMs) {
                return { ...reading, retryAt: new Date(Math.min(input.endsAtMs, context.nowMs + COUNTED_CLOSE_RETRY_MS)).toISOString() };
            }
            if (reading.state !== 'settled') return reading;
            const { result, choice } = reading.reading;
            const goalMet = visitorGoalMet(input.goodEnough, reading.reading, input.baselineVersionId);
            return {
                state: reading.state, split, readingCase: result.case, ...(goalMet === undefined ? {} : { goalMet }),
                limitReached: result.limits.some(limit => limit.contrasts.some(contrast => contrast.judgment === 'worse')), ...(reading.revision === undefined ? {} : { revision: reading.revision }),
                tries: projectWorkflowVisitorTriesV1(split, row, input.baselineVersionId, input.comparison),
                ...(result.keepVersion === null ? {} : { favouredVersionId: result.keepVersion }),
                ...(choice.kind === 'keep' ? { autoKeptVersionId: choice.versionId } : {}),
            };
        }
        case 'visitor_question': {
            const canAnswer = context.nowMs < input.endsAtMs && input.revision !== undefined;
            const askWinner = canAnswer && input.autoKeptVersionId === undefined
                && (input.winner === 'person' || (input.favouredVersionId === undefined && (input.nextRound === 'ask' || !input.nextVersions?.length)));
            const question = prepareWorkflowVisitorQuestionV1({
                askWinner, nextRound: input.nextRound, answerUntilMs: input.endsAtMs,
                favouredVersionId: input.favouredVersionId,
                nextVersionIds: canAnswer ? input.nextVersions?.map(v => v.id) ?? [] : [],
                nextResultOnMs: input.nextResultOnMs,
            });
            return { question, askWinner, askNext: question?.asks.includes('next_round') ?? false,
                eligibleVersions: [input.baselineVersionId, ...input.versions.map(v => v.id)],
                answerUntil: new Date(input.endsAtMs).toISOString() };
        }
        case 'visitor_decision': {
            const choice = input.explicitAnswer?.choice ?? input.answer;
            const selectedVersionId = input.explicitAnswer?.versionId;
            if (input.question.askWinner && input.explicitAnswer?.choice === 'go_back'
                && input.revision !== undefined && input.split) {
                return { show: false, stop: { ...revisionAddress(input.split), expectedRevision: input.revision,
                    allocationRevision: input.split.allocationRevision } };
            }
            const keepRequested = input.question.askWinner && (choice === 'keep' || choice === 'keep_and_show');
            const show = input.question.askNext && (choice === 'show' || choice === 'keep_and_show');
            if (!keepRequested) return { show };
            if ((choice === 'keep_and_show' && !input.question.askNext) || input.revision === undefined || !selectedVersionId || !input.question.eligibleVersions.includes(selectedVersionId)) {
                return { show: false, reason: 'choice_unavailable' as const };
            }
            return { show, keep: { ...revisionAddress(input.address), expectedRevision: input.revision, versionId: selectedVersionId } };
        }
        case 'visitor_permission': {
            if (!input.planned || !input.checked || context.nowMs >= input.endsAtMs
                || (input.decision?.keep && !input.keep)) return { show: false };
            const show = input.nextRound === 'ask' ? input.askNext && input.decision?.show === true
                : !input.askWinner || input.keep !== undefined;
            const keptVersionId = input.keep ? input.decision?.keep?.versionId : undefined;
            return { show, revision: input.keep?.revision ?? input.revision,
                ...(keptVersionId === undefined ? {} : { keptVersionId }) };
        }
        case 'visitor_finish': {
            const rounds = (input.rounds ?? []).flatMap(round => {
                const record = round['visitor-round']?.['visitor-record'];
                return record ? [record] : [];
            });
            const recorded = recordWorkflowVisitorRoundsV1(rounds);
            const endsAtMs = rounds.find(round => round.endsAtMs !== undefined)?.endsAtMs ?? input.endsAtMs;
            return { ...recorded, ...(endsAtMs === null ? {} : { endsAtMs }),
                ...(endsAtMs !== null && context.nowMs >= endsAtMs && !recorded.keep ? { end: 'time' as const } : {}) };
        }
        case 'visitor_record': {
            const versionId = input.autoKeptVersionId ?? input.keepRequested;
            const keep = versionId === undefined ? null : input.autoKeptVersionId || input.keep
                ? { by: input.autoKeptVersionId ? 'results' as const : 'person' as const, versionId, state: 'confirmed' as const }
                : { by: 'person' as const, versionId, state: 'refused' as const };
            const reports = input.reports?.filter(({ versionId }) => input.planned?.some(candidate => candidate.id === versionId));
            const restore = input.stopRequested === undefined ? undefined
                : { state: input.restored ? 'confirmed' as const : 'unconfirmed' as const };
            const startRefusal = input.startRefusal ?? input.previews?.reason;
            return { round: input.round, keep,
                ...(restore === undefined ? {} : { restore }),
                ...(input.endsAtMs === undefined ? {} : { endsAtMs: input.endsAtMs }),
                ...(reports?.length ? { reports } : {}),
                ...(startRefusal === undefined ? {} : { startRefusal }),
                ...(input.previews === undefined ? {} : { previews: input.previews }),
                ...(input.view === undefined ? {} : { view: input.view }),
                ...(input.release === undefined ? {} : { release: input.release }),
                ...(input.question === undefined ? {} : { question: input.question }),
                ...(input.reading === undefined ? {} : { reading: input.reading }) };
        }
    }
}
