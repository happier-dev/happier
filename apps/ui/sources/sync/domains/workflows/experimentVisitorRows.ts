import { DEPLOYMENT_VERSION_ALLOCATION_CHANGED_REASON_V1 } from '@happier-dev/protocol/deployments/deploymentVersionRefusalsV1';
import type { WorkflowRunOwnerCancelResultV1 } from '@happier-dev/protocol/workflows/actionsV1';
import type { WorkflowProgressEnvelopeV1, WorkflowRunInvocationIndexV1, WorkflowRunSummaryV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { recordWorkflowVisitorRoundsV1, WorkflowVisitorRoundRecordV1Schema, type WorkflowVisitorRoundRecordV1 } from '@happier-dev/protocol/workflows/workflowVisitorReleaseV1';

import { compareInvocationOrder } from '@/sync/store/domains/workflowRuns';

import type { ExperimentVisitorGoal, ExperimentVisitorOutcome, ExperimentVisitorRecord } from './experimentVisitorRecord';

type Row = Readonly<{ index: WorkflowRunInvocationIndexV1; progress: WorkflowProgressEnvelopeV1 }>;
type Steps = Map<string, Row>;
type Json = Readonly<Record<string, unknown>>;

/** What Stop was told about the visitors, for as long as the page stays open; the Run itself keeps only whether it can be asked again. */
export type ExperimentVisitorStop = Readonly<{ pending: boolean; answer?: WorkflowRunOwnerCancelResultV1['onStop'] }>;

export type ExperimentVisitorWait = Readonly<{
    blockId: 'visitor-answer' | 'visitor-answer-next';
    address: Readonly<{ runId: string; invocationRecordId: string }>;
    contentRevision: WorkflowRunInvocationIndexV1['contentRevision'];
}>;

const ROUNDS = 'visitor-rounds';
/** What a step of an open round means on the page. A step that isn't here changes nothing about what the rounds say themselves. */
const STAGES: Readonly<Record<string, ExperimentVisitorRecord['stage'] | 'decided'>> = {
    'visitor-reading-retry': 'reading', 'visitor-reading-list': 'reading', 'visitor-read': 'reading',
    'visitor-admission-list': 'making', 'visitor-plan': 'making', 'visitor-build': 'making',
    'visitor-check': 'checking', 'visitor-previews': 'checking',
    'visitor-question': 'decided', 'visitor-answer': 'decided', 'visitor-answer-next': 'decided', 'visitor-decision': 'decided', 'visitor-keep': 'decided', 'visitor-restore': 'decided', 'visitor-permission': 'decided',
    'visitor-push': 'publishing', 'visitor-pr': 'publishing', 'visitor-deploy': 'publishing', 'visitor-release': 'publishing', 'visitor-domains': 'publishing',
    'visitor-site-check': 'publishing', 'visitor-site-previews': 'publishing', 'visitor-list': 'publishing', 'visitor-save': 'publishing', 'visitor-register': 'publishing',
    'visitor-start': 'publishing', 'visitor-switch': 'publishing', 'visitor-running-list': 'publishing',
};
const ENDED: ReadonlySet<WorkflowRunSummaryV1['state']> = new Set(['succeeded', 'failed', 'cancelled', 'skipped']);

const object = (value: unknown): Json | undefined => typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Json : undefined;
const text = (value: unknown) => typeof value === 'string' ? value : undefined;
const result = (steps: Steps, blockId: string) => {
    const row = steps.get(blockId);
    return row?.index.lifecycle === 'completed' ? object(row.progress.result) : undefined;
};
const ran = (row: Row | undefined) => row !== undefined && row.index.lifecycle !== 'skipped' && row.index.lifecycle !== 'pending';

/** What this Run says about visitors: its recorded rounds, and the open one from the steps that are done. Nothing when visitors have no part in it. */
export function readExperimentVisitorRows(run: WorkflowRunSummaryV1, rows: readonly Row[], stop?: ExperimentVisitorStop): Readonly<{ visitors?: ExperimentVisitorRecord; visitorAnswer?: ExperimentVisitorWait; endReason?: NonNullable<WorkflowProgressEnvelopeV1['reason']>; endBlockId?: string }> {
    const byRound = new Map<number, Steps>();
    let about = false;
    let environment: Json | undefined;
    for (const row of rows) {
        const { blockId, scope } = row.progress.invocationPath;
        if (!blockId.startsWith('visitor-') || row.index.lifecycle === 'skipped' && scope.length === 0) continue;
        about = true;
        if (scope.length === 0 && blockId === 'visitor-environment' && row.index.lifecycle === 'completed') {
            environment = object(object(row.progress.result)?.environment);
        }
        const at = scope.find((entry) => entry.blockId === ROUNDS);
        if (at?.kind !== 'iteration') continue;
        const steps = byRound.get(at.index) ?? new Map<string, Row>();
        const known = steps.get(blockId);
        if (known === undefined || compareInvocationOrder(known.index, row.index) < 0) steps.set(blockId, row);
        byRound.set(at.index, steps);
    }
    if (!about) return {};
    const rounds = [...byRound].sort(([left], [right]) => left - right).map(([index, steps]) => ({ round: index + 1, steps }));
    const last = rounds.at(-1);
    const failedRun = run.state === 'failed' || run.state === 'outcome_uncertain'
        || run.state === 'interrupted' && !run.availability.resumeBoundary;
    const failures = failedRun ? [...last?.steps.values() ?? []].filter(({ index, progress }) =>
        (index.lifecycle === 'failed' || index.lifecycle === 'outcome_uncertain') && progress.invocationPath.blockId !== 'visitor-keep')
        .sort((left, right) => compareInvocationOrder(left.index, right.index)) : [];
    // A failed child keeps its reason. Its enclosing steps may only keep the code.
    const parents = new Set(failures.map(({ index }) => index.parentRecordId));
    const failed = failures.find(({ index }) => !parents.has(index.id))?.progress;
    const ended = ENDED.has(run.state) || run.state === 'outcome_uncertain' || failed !== undefined;
    const recorded = recordWorkflowVisitorRoundsV1(rounds.flatMap(({ round, steps }) => readRound(round, steps) ?? []));

    const decided = new Map<string, ExperimentVisitorOutcome>();
    let currentKeep: ExperimentVisitorRecord['keep'];
    let keep: ExperimentVisitorRecord['keep'];
    let endsAtMs: number | undefined;
    let goal: ExperimentVisitorGoal | undefined;
    for (const { steps } of rounds) {
        goal = readGoal(steps) ?? goal;
        const kept = readKeep(steps);
        currentKeep = kept;
        if (kept) keep = kept;
        if (kept?.by === 'person' && kept.state === 'confirmed') decided.set(kept.versionId, 'kept');
        const favoured = text(object(result(steps, 'visitor-question')?.question)?.favouredVersionId);
        if (favoured !== undefined && result(steps, 'visitor-answer')?.choice === 'go_back') decided.set(favoured, 'left_out');
        const planned = result(steps, 'visitor-switch')?.endsAtMs ?? result(steps, 'visitor-plan')?.endsAtMs;
        if (typeof planned === 'number') endsAtMs = planned;
    }
    const now = ended || last === undefined ? undefined : [...last.steps.values()].filter(ran)
        .reduce<Row | undefined>((newest, row) => newest && compareInvocationOrder(newest.index, row.index) > 0 ? newest : row, undefined)
        ?.progress.invocationPath.blockId;
    const step = now === undefined ? undefined : STAGES[now];
    const stage = ended || step === 'decided' ? undefined : step ?? recorded.stage;
    const { question, wait } = readQuestion(last?.steps, recorded.question);
    const goBack = rounds.map(({ steps }) => steps.get('visitor-restore')).filter(ran).at(-1);
    const restore = readRestore(run, rows, rounds.some(({ steps }) => ran(steps.get('visitor-switch'))), stop)
        ?? (goBack?.index.lifecycle === 'failed' ? restoreRefusal(text(object(goBack.progress.result)?.reason) ?? goBack.progress.reason?.code) : recorded.restore);
    const { place, unnamedPlaceId } = readPlace(rounds.map(({ steps }) => steps), recorded.rounds.flatMap((round) => 'split' in round ? [round.split.environmentId] : [])[0]);
    const makes = last !== undefined && (stage === 'making' || stage === 'checking' || stage === 'publishing') && !recorded.rounds.some(({ round }) => round === last.round);
    const visibleKeep = ended ? keep : wait === undefined && (now === 'visitor-record' || step === 'decided') ? currentKeep : undefined;
    const projectSourceId = text(environment?.projectSourceId);
    const failedBuild = last && failed?.invocationPath.blockId === 'visitor-deploy'
        ? readFailedBuild(last.round, last.steps, environment, currentKeep)
        : undefined;
    return {
        visitors: {
            ...(goal === undefined ? {} : { goal }),
            versions: recorded.versions,
            rounds: [...recorded.rounds.map((round) => 'results' in round && round.results !== undefined
                ? { ...round, results: round.results.map((entry) => ({ ...entry, ...(decided.has(entry.versionId) ? { outcome: decided.get(entry.versionId) } : {}) })) } : round),
            ...(makes ? [{ round: last.round }] : [])],
            ...(place === undefined ? {} : { place }), ...(projectSourceId === undefined ? {} : { projectSourceId }), ...(unnamedPlaceId === undefined ? {} : { unnamedPlaceId }), ...(endsAtMs === undefined ? {} : { endsAtMs }), ...(stage ? { stage } : {}),
            ...(recorded.readingProblem === undefined ? {} : { readingProblem: recorded.readingProblem }),
            ...(question ? { question } : {}),
            ...(failedBuild ? { failedBuild } : {}),
            ...(recorded.startRefusal === 'fallback_unverified' ? { startRefusal: recorded.startRefusal } : {}),
            // While the next round is made or shown, that is the news; what was kept before stands in the path.
            ...(visibleKeep ? { keep: visibleKeep } : {}),
            ...(restore ? { restore } : {}),
        },
        ...(wait ? { visitorAnswer: wait } : {}),
        ...(failed?.reason ? { endReason: failed.reason, endBlockId: failed.invocationPath.blockId } : {}),
    };
}

function readFailedBuild(round: number, steps: Steps, environment: Json | undefined, keep: ExperimentVisitorRecord['keep']): ExperimentVisitorRecord['failedBuild'] {
    const row = steps.get('visitor-deploy');
    const receipt = row?.index.lifecycle === 'failed' ? object(row.progress.result) : undefined;
    if (object(receipt?.failure)?.phase !== 'build') return undefined;
    const deploymentId = text(receipt?.deploymentId);
    const serverId = text(environment?.serverId);
    const projectSourceId = text(environment?.projectSourceId);
    const environmentId = text(environment?.id);
    if (!deploymentId || !serverId || !projectSourceId || !environmentId) return undefined;
    // A failed image build has not replaced the serving deployment. A later round
    // may still have a split unless its own Keep was confirmed.
    const baselineVersionId = keep?.state === 'confirmed' ? keep.versionId
        : round === 1 ? text(result(steps, 'visitor-plan')?.baselineVersionId) : undefined;
    return { deploymentId, serverId, projectSourceId, environmentId, ...(baselineVersionId ? { baselineVersionId } : {}) };
}

function readRound(round: number, steps: Steps): WorkflowVisitorRoundRecordV1 | undefined {
    const recorded = result(steps, 'visitor-record');
    const reading = result(steps, 'visitor-read');
    const previews = result(steps, 'visitor-previews');
    if (recorded) {
        const savedReading = object(recorded.reading);
        const savedPreviews = object(recorded.previews);
        // Older round records omit facts that the underlying steps already saved.
        return WorkflowVisitorRoundRecordV1Schema.safeParse({
            ...recorded,
            ...(savedReading && { reading: { favouredVersionId: reading?.favouredVersionId, ...savedReading } }),
            ...(savedPreviews && { previews: { reason: previews?.reason, ...savedPreviews } }),
        }).data;
    }
    return WorkflowVisitorRoundRecordV1Schema.safeParse({
        round, keep: null,
        ...Object.fromEntries(([['reading', reading], ['previews', previews], ['view', result(steps, 'visitor-view')],
            ['question', result(steps, 'visitor-question')?.question]] as const).filter(([, value]) => value !== undefined)),
    }).data;
}

/** What was counted stands in the step that read it. */
function readGoal(steps: Steps): ExperimentVisitorGoal | undefined {
    const progress = steps.get('visitor-read')?.progress;
    const input = object(progress?.execution?.kind === 'action' ? progress.execution.input : undefined);
    const goal = object(object(input?.comparison)?.goal);
    const unit = text(goal?.unit);
    if (unit === undefined) return undefined;
    const enough = object(input?.goodEnough);
    // The Run holds the two against each other only when they are the same measure in the same unit.
    const same = enough?.measure === goal?.id && enough?.unit === unit;
    const target = same ? text(enough?.target) : undefined;
    return { unit, share: goal?.kind === 'rate', comparator: (same ? text(enough?.comparator) : undefined) ?? (goal?.direction === 'lower' ? 'lte' : 'gte'), ...(target === undefined ? {} : { target }) };
}

function readKeep(steps: Steps): ExperimentVisitorRecord['keep'] {
    const byResults = text(result(steps, 'visitor-read')?.autoKeptVersionId);
    if (byResults !== undefined) return { by: 'results', versionId: byResults, state: 'confirmed' };
    const versionId = text(object(result(steps, 'visitor-decision')?.keep)?.versionId);
    if (versionId === undefined) return undefined;
    const row = steps.get('visitor-keep');
    switch (row?.index.lifecycle) {
        case 'completed': return { by: 'person', versionId, state: 'confirmed' };
        case 'failed': case 'cancelled': case 'skipped': case 'outcome_uncertain':
            return { by: 'person', versionId, state: 'refused', ...(row.progress.reason ? { problem: row.progress.reason.code } : {}) };
        default: return { by: 'person', versionId, state: 'asked' };
    }
}

/** The site by the name its own list gave it, last. The Home can't open the name in an encrypted Project and lists the ID there. */
function readPlace(rounds: readonly Steps[], environmentId: string | undefined): Pick<ExperimentVisitorRecord, 'place' | 'unnamedPlaceId'> {
    if (environmentId === undefined) return {};
    const place = rounds.flatMap((steps) => ['visitor-admission-list', 'visitor-running-list'].flatMap((blockId) => {
        const items = result(steps, blockId)?.items;
        return Array.isArray(items) ? items.flatMap((item) => object(item)?.environmentId === environmentId ? text(object(item)?.environmentName) ?? [] : []) : [];
    })).at(-1);
    return place === environmentId ? { unnamedPlaceId: environmentId } : place === undefined ? {} : { place };
}

/** A question stands only while its own wait is open. A wait that ended without an answer was skipped by its day. */
function readQuestion(steps: Steps | undefined, question: ExperimentVisitorRecord['question'] | null): Readonly<{ question?: ExperimentVisitorRecord['question']; wait?: ExperimentVisitorWait }> {
    if (steps === undefined || !question || !result(steps, 'visitor-question')?.question) return {};
    const blockId = question.asks.includes('winner') ? 'visitor-answer' : 'visitor-answer-next';
    const row = steps.get(blockId);
    if (row?.index.lifecycle === 'skipped') return { question: { ...question, expired: true } };
    if (row?.index.lifecycle !== 'waiting_for_review') return {};
    return { question, wait: { blockId, address: { runId: row.index.runId, invocationRecordId: row.index.id }, contentRevision: row.index.contentRevision } };
}

function restoreRefusal(code: string | undefined, canRetry = false): ExperimentVisitorRecord['restore'] {
    return {
        state: code === DEPLOYMENT_VERSION_ALLOCATION_CHANGED_REASON_V1 && !canRetry ? 'superseded' : 'unconfirmed',
        ...(code === undefined ? {} : { code }),
    };
}

/** Stopping is over only once the site said so: a Run that keeps the address of its Stop was never told. */
function readRestore(run: WorkflowRunSummaryV1, rows: readonly Row[], shown: boolean, stop: ExperimentVisitorStop | undefined): ExperimentVisitorRecord['restore'] {
    const cancelled = run.state === 'cancelled';
    if (!shown) return cancelled ? { state: 'not_needed' } : undefined;
    if (stop?.pending) return { state: 'asked', ...(cancelled ? { again: true } : {}) };
    const { answer } = stop ?? {};
    const refusal = answer && answer.status !== 'confirmed' ? object(answer.result) : undefined;
    const code = text(object(refusal?.details)?.reason) ?? text(refusal?.error);
    if (cancelled) {
        if (run.availability.cancel) return restoreRefusal(code, true);
        if (answer === undefined || answer.status === 'confirmed') return undefined;
        return restoreRefusal(code);
    }
    return !ENDED.has(run.state) && rows.some(({ index }) => index.lifecycle === 'cancel_requested') ? { state: 'asked' } : undefined;
}
